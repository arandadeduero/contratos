import test from 'ava';

import { fetchText, nextPageGuesses, withPrefetch } from '../lib/http.js';

const ok = (body) => ({ ok: true, status: 200, text: async () => body });
const fail = (status, statusText = '') => ({ ok: false, status, statusText, text: async () => '' });

// fetch falso que va devolviendo (o lanzando) las respuestas indicadas, en orden
const sequence = (...steps) => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    const step = steps[Math.min(calls.length - 1, steps.length - 1)];
    if (step instanceof Error) throw step;
    return step;
  };
  return { fetchImpl, calls };
};

test('devuelve el texto de la respuesta', async (t) => {
  const { fetchImpl, calls } = sequence(ok('<feed/>'));
  t.is(await fetchText('https://example.test/feed.atom', { fetchImpl }), '<feed/>');
  t.deepEqual(calls, ['https://example.test/feed.atom']);
});

test('reintenta con espera creciente y acaba funcionando', async (t) => {
  const { fetchImpl, calls } = sequence(fail(503, 'Service Unavailable'), new Error('socket hang up'), ok('ya'));
  const waits = [];
  const logs = [];
  const result = await fetchText('https://example.test/a', {
    fetchImpl,
    baseDelayMs: 1000,
    sleep: async (ms) => { waits.push(ms); },
    log: (m) => logs.push(m),
  });
  t.is(result, 'ya');
  t.is(calls.length, 3);
  t.deepEqual(waits, [1000, 2000]);
  t.is(logs.length, 2);
  t.regex(logs[0], /HTTP 503 Service Unavailable/);
  t.regex(logs[1], /socket hang up/);
});

test('falla tras agotar los intentos conservando la causa', async (t) => {
  const { fetchImpl, calls } = sequence(fail(500, 'Internal Server Error'));
  const error = await t.throwsAsync(fetchText('https://example.test/b', {
    fetchImpl, attempts: 2, sleep: async () => {},
  }), { message: /tras 2 intentos: HTTP 500/ });
  t.is(calls.length, 2);
  t.regex(error.cause.message, /HTTP 500/);
});

test('un error de red también se reintenta y se informa', async (t) => {
  const { fetchImpl, calls } = sequence(new Error('ECONNRESET'));
  await t.throwsAsync(fetchText('https://example.test/c', {
    fetchImpl, attempts: 3, sleep: async () => {},
  }), { message: /ECONNRESET/ });
  t.is(calls.length, 3);
});

test('cada petición lleva un límite de tiempo y una petición colgada acaba por fallar', async (t) => {
  const signals = [];
  // fetch que no responde nunca, salvo que se aborte la señal
  const hanging = (url, { signal }) => new Promise((resolve, reject) => {
    signals.push(signal);
    signal.addEventListener('abort', () => reject(signal.reason));
  });
  // AbortSignal.timeout no mantiene vivo el proceso (en producción lo hace el socket real): se simula aquí
  const keepAlive = setInterval(() => {}, 10);
  const error = await t.throwsAsync(fetchText('https://example.test/lento', {
    fetchImpl: hanging, attempts: 2, timeoutMs: 30, sleep: async () => {},
  }), { message: /tras 2 intentos/ }).finally(() => clearInterval(keepAlive));
  t.is(signals.length, 2);
  t.true(signals.every((s) => s.aborted));
  t.regex(error.cause.message, /timeout|aborted|abort/i);
});

test('usa una espera real por defecto', async (t) => {
  const { fetchImpl } = sequence(fail(502), ok('bien'));
  t.is(await fetchText('https://example.test/d', { fetchImpl, attempts: 2, baseDelayMs: 1 }), 'bien');
});

test('envía encabezados de navegador: sin User-Agent el cortafuegos de la Plataforma responde «Request Rejected»', async (t) => {
  let init;
  const fetchImpl = async (url, options) => { init = options; return ok('x'); };
  await fetchText('https://example.test/f', { fetchImpl });
  t.regex(init.headers['User-Agent'], /^Mozilla\/5\.0 .*Chrome\//);
  t.truthy(init.headers.Accept);
});

test('fetchText se puede cancelar con una señal externa', async (t) => {
  const controller = new AbortController();
  const fetchImpl = (url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('cancelada')));
  });
  const pending = fetchText('https://example.test/x', { fetchImpl, attempts: 1, signal: controller.signal });
  controller.abort();
  await t.throwsAsync(pending, { message: /cancelada/ });
});

const BATCH = 'https://example.test/feed_20261209_211303';

test('nextPageGuesses adivina las páginas siguientes de una tanda y nada fuera de ella', (t) => {
  t.deepEqual(nextPageGuesses(`${BATCH}.atom`, 2), [`${BATCH}_1.atom`, `${BATCH}_2.atom`]);
  t.deepEqual(nextPageGuesses(`${BATCH}_3.atom`, 2), [`${BATCH}_4.atom`, `${BATCH}_5.atom`]);
  t.deepEqual(nextPageGuesses('https://example.test/feed.atom', 2), []);
  t.deepEqual(nextPageGuesses('https://example.test/detalle?idEvl=abc', 2), []);
});

// servidor falso: `pages` son las que existen; las demás responden HTML, como la Plataforma (HTTP 200)
const prefetchServer = (pages) => {
  const normal = [];
  const speculative = [];
  const signals = [];
  const body = (url) => pages[url] ?? '<html>no existe</html>';
  const fetchPage = withPrefetch(async (url) => { normal.push(url); return body(url); }, {
    speculate: async (url, signal) => {
      speculative.push(url);
      signals.push(signal);
      if (pages[url] instanceof Error) throw pages[url];
      return body(url);
    },
  });
  return {
    fetchPage, normal, speculative, signals,
  };
};

test('withPrefetch adelanta las páginas siguientes y las sirve sin volver a pedirlas', async (t) => {
  const {
    fetchPage, normal, speculative,
  } = prefetchServer({
    [`${BATCH}.atom`]: '<feed>0</feed>', [`${BATCH}_1.atom`]: '<feed>1</feed>', [`${BATCH}_2.atom`]: '<feed>2</feed>',
  });
  t.is(await fetchPage('https://example.test/feed.atom'), '<html>no existe</html>'); // la primera no se adivina
  t.deepEqual(speculative, []);
  t.is(await fetchPage(`${BATCH}.atom`), '<feed>0</feed>');
  t.is(await fetchPage(`${BATCH}_1.atom`), '<feed>1</feed>');
  t.is(await fetchPage(`${BATCH}_2.atom`), '<feed>2</feed>');
  t.deepEqual(normal, ['https://example.test/feed.atom', `${BATCH}.atom`]);
  // cada página se adelanta una sola vez
  t.deepEqual(speculative, [`${BATCH}_1.atom`, `${BATCH}_2.atom`, `${BATCH}_3.atom`, `${BATCH}_4.atom`]);
});

test('withPrefetch descarga con normalidad si lo adelantado falló o no es un feed', async (t) => {
  const { fetchPage, normal } = prefetchServer({ [`${BATCH}_1.atom`]: new Error('cortada') });
  await fetchPage(`${BATCH}.atom`);
  await fetchPage(`${BATCH}_1.atom`); // lo adelantado lanzó un error
  await fetchPage(`${BATCH}_2.atom`); // lo adelantado era HTML
  t.deepEqual(normal, [`${BATCH}.atom`, `${BATCH}_1.atom`, `${BATCH}_2.atom`]);
});

test('withPrefetch: stop cancela lo adelantado y deja de adelantar', async (t) => {
  const { fetchPage, speculative, signals } = prefetchServer({});
  await fetchPage(`${BATCH}.atom`);
  t.false(signals[0].aborted);
  fetchPage.stop();
  t.true(signals.every((signal) => signal.aborted));
  await fetchPage(`${BATCH}_5.atom`);
  t.is(speculative.length, 2);
});
