import test from 'ava';

import { createGraphClient } from '../lib/graph.js';

const OIDC_REQUEST = 'oidc-request-SECRET';
const OIDC_JWT = 'github.jwt.SECRET';
const GRAPH_TOKEN = 'graph-access-SECRET';
const ENV = { ACTIONS_ID_TOKEN_REQUEST_URL: 'https://oidc.test/token?api-version=2.0', ACTIONS_ID_TOKEN_REQUEST_TOKEN: OIDC_REQUEST };
const CONFIG = { tenant: 'arandadeduero.es', clientId: 'app-id', from: 'no-reply@arandadeduero.es' };

const json = (status, body, headers = {}) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers });

// Simula GitHub (OIDC), Entra ID y Graph; `sendStatus` permite forzar un fallo de Graph.
const fakeFetch = ({ sendStatus = 202, entra = () => json(200, { access_token: GRAPH_TOKEN }) } = {}) => {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const href = `${url}`;
    calls.push({ href, init });
    if (href.startsWith('https://oidc.test/')) return json(200, { value: OIDC_JWT });
    if (href.startsWith('https://login.microsoftonline.com/')) return entra();
    if (sendStatus !== 202) return json(sendStatus, { error: { code: 'ErrorAccessDenied', message: 'Access is denied.' } });
    return json(202, undefined, { 'request-id': 'req-1' });
  };
  return { calls, fetch };
};

test('send: canjea el token OIDC de GitHub en Entra ID y envía por Graph solo en CCO', async (t) => {
  const { calls, fetch } = fakeFetch();
  const client = createGraphClient({ ...CONFIG, env: ENV, fetch });
  const result = await client.send({
    bcc: ['uno@example.com', 'dos@example.org'], subject: 'Asunto', text: 'texto', html: '<p>html</p>',
  });
  t.deepEqual(result, { id: 'req-1' });

  const [oidc, entra, send] = calls;
  t.is(new URL(oidc.href).searchParams.get('audience'), 'api://AzureADTokenExchange');
  t.is(new URL(oidc.href).searchParams.get('api-version'), '2.0'); // conserva la consulta que pone GitHub
  t.is(oidc.init.headers.Authorization, `Bearer ${OIDC_REQUEST}`);

  t.is(entra.href, 'https://login.microsoftonline.com/arandadeduero.es/oauth2/v2.0/token');
  const form = entra.init.body;
  t.is(form.get('client_id'), 'app-id');
  t.is(form.get('grant_type'), 'client_credentials');
  t.is(form.get('client_assertion'), OIDC_JWT);
  t.is(form.get('scope'), 'https://graph.microsoft.com/.default');

  t.is(send.href, 'https://graph.microsoft.com/v1.0/users/no-reply%40arandadeduero.es/sendMail');
  t.is(send.init.headers.Authorization, `Bearer ${GRAPH_TOKEN}`);
  const { message, saveToSentItems } = JSON.parse(send.init.body);
  t.false(saveToSentItems);
  t.deepEqual(Object.keys(message).sort(), ['bccRecipients', 'body', 'subject']); // ni toRecipients ni ccRecipients
  t.deepEqual(message.bccRecipients.map((r) => r.emailAddress.address), ['uno@example.com', 'dos@example.org']);
  t.deepEqual(message.body, { contentType: 'HTML', content: '<p>html</p>' });
});

test('send: sin HTML manda texto, y reutiliza el token en varios mensajes', async (t) => {
  const { calls, fetch } = fakeFetch();
  const client = createGraphClient({ ...CONFIG, env: ENV, fetch });
  await client.send({ bcc: ['a@x.com'], subject: 's', text: 'solo texto' });
  await client.send({ bcc: ['b@x.com'], subject: 's', text: 'otra vez' });
  t.is(calls.length, 4); // OIDC + Entra una vez, y dos envíos
  t.deepEqual(JSON.parse(calls[3].init.body).message.body, { contentType: 'Text', content: 'otra vez' });
});

test('los errores de Entra ID y de Graph dicen el código sin incluir tokens ni destinatarios', async (t) => {
  const entra = () => json(400, { error: 'invalid_client', error_description: 'AADSTS700213: No matching federated identity record found.\r\nTrace ID: x' });
  const bad = createGraphClient({ ...CONFIG, env: ENV, fetch: fakeFetch({ entra }).fetch });
  const error = await t.throwsAsync(bad.send({ bcc: ['secreto@example.com'], subject: 's', text: 't' }));
  t.is(error.message, 'Canjear el token en Microsoft Entra ID falló (HTTP 400): invalid_client: AADSTS700213: No matching federated identity record found.');

  const denied = createGraphClient({ ...CONFIG, env: ENV, fetch: fakeFetch({ sendStatus: 403 }).fetch });
  const graphError = await t.throwsAsync(denied.send({ bcc: ['secreto@example.com'], subject: 's', text: 't' }));
  t.is(graphError.message, 'Enviar el correo por Microsoft Graph falló (HTTP 403): ErrorAccessDenied: Access is denied.');
  for (const e of [error, graphError]) t.notRegex(e.message, /SECRET|secreto/);
});
