// Envío por Microsoft Graph (sendMail) desde un buzón compartido de Microsoft 365, sin secretos guardados: GitHub
// Actions emite un token OIDC (requiere `permissions: id-token: write`) y Microsoft Entra ID lo canjea por un token de
// Graph gracias a la credencial federada de la app (ver README, «Correo»). La app solo puede enviar como el buzón
// remitente: lo limita Exchange (RBAC for Applications), no este código.
//
// Ningún mensaje de error incluye tokens ni destinatarios: los logs de Actions son públicos.

const GITHUB_AUDIENCE = 'api://AzureADTokenExchange';
const GRAPH = 'https://graph.microsoft.com/v1.0';

// Lanza un error legible con el código que devuelve el servicio (nunca el cuerpo entero ni cabeceras).
const failure = async (response, what) => {
  const data = await response.json().catch(() => ({}));
  const detail = data.error?.code
    ? `${data.error.code}: ${data.error.message ?? ''}`
    : [data.error, `${data.error_description ?? ''}`.split(/\r?\n/)[0]].filter(Boolean).join(': ');
  return new Error(`${what} falló (HTTP ${response.status})${detail ? `: ${detail}` : ''}`);
};

const getJson = async (response, what) => {
  if (!response.ok) throw await failure(response, what);
  return response.json();
};

// `env` aporta ACTIONS_ID_TOKEN_REQUEST_URL/TOKEN (los pone GitHub). `fetch` se inyecta en los tests.
export const createGraphClient = ({
  tenant, clientId, from, env = process.env, fetch = globalThis.fetch,
}) => {
  let token;
  const accessToken = async () => {
    if (token) return token;
    const url = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
    url.searchParams.set('audience', GITHUB_AUDIENCE);
    const oidc = await getJson(
      await fetch(url, { headers: { Authorization: `Bearer ${env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` } }),
      'Pedir el token OIDC a GitHub',
    );
    const entra = await getJson(await fetch(`https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`, {
      method: 'POST',
      body: new URLSearchParams({
        client_id: clientId,
        grant_type: 'client_credentials',
        scope: 'https://graph.microsoft.com/.default',
        client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
        client_assertion: oidc.value,
      }),
    }), 'Canjear el token en Microsoft Entra ID');
    token = entra.access_token;
    return token;
  };

  return {
    // Graph solo admite un cuerpo por mensaje: HTML si lo hay, si no texto. Devuelve { id } (request-id de Graph).
    send: async ({
      bcc, subject, text, html,
    }) => {
      const response = await fetch(`${GRAPH}/users/${encodeURIComponent(from)}/sendMail`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: {
            subject,
            body: html ? { contentType: 'HTML', content: html } : { contentType: 'Text', content: text },
            bccRecipients: bcc.map((address) => ({ emailAddress: { address } })),
          },
          saveToSentItems: false,
        }),
      });
      if (!response.ok) throw await failure(response, 'Enviar el correo por Microsoft Graph');
      return { id: response.headers.get('request-id') };
    },
  };
};
