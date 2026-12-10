// Descarga de texto con reintentos y límite de tiempo por petición (sin él, una página colgada bloquea la ejecución
// hasta que el cliente se rinde). El límite es holgado: el servidor de la Plataforma llega a tardar varios
// minutos en servir una página de un feed (hasta 15 MB; desde los runners de GitHub superó los 5 min) y un límite
// menor la abortaba una y otra vez.
// `fetchImpl` y `sleep` son inyectables para poder testearlo sin red ni esperas.

// El cortafuegos de la Plataforma responde «Request Rejected» (con HTTP 200) a las peticiones sin User-Agent de
// navegador, que es lo que envía Node por defecto. Con estos encabezados las fichas y los documentos se sirven.
export const BROWSER_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'es-ES,es;q=0.9',
};

const defaultSleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

export const fetchText = async (url, {
  fetchImpl = fetch,
  attempts = 3,
  timeoutMs = 600000,
  baseDelayMs = 5000,
  sleep = defaultSleep,
  log = () => {},
  signal = null,
} = {}) => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      // la señal cubre la petición y la lectura del cuerpo; `signal` permite además cancelarla desde fuera
      const timeout = AbortSignal.timeout(timeoutMs);
      const response = await fetchImpl(url, {
        headers: BROWSER_HEADERS,
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} ${response.statusText ?? ''}`.trim());
      }
      return await response.text();
    } catch (error) {
      if (attempt >= attempts) {
        throw new Error(`No se pudo descargar ${url} tras ${attempts} intentos: ${error.message}`, { cause: error });
      }
      log(`Intento ${attempt} fallido para ${url} (${error.message}); reintentando...`);
      await sleep(attempt * baseDelayMs);
    }
  }
};

// Páginas siguientes probables de un feed. La Plataforma publica cada tanda como `<feed>_AAAAMMDD_HHMMSS.atom`,
// `..._1.atom`, `..._2.atom`...; el nombre de la tanda siguiente (otra fecha) no se puede adivinar.
// El patrón no está documentado: solo sirve para adelantar trabajo, nunca para decidir qué página toca.
const PAGE_RE = /^(.*_\d{8}_\d{6})(?:_(\d+))?\.atom$/;
export const nextPageGuesses = (url, ahead) => {
  const match = PAGE_RE.exec(url);
  if (!match) return [];
  const current = Number(match[2] ?? 0);
  return Array.from({ length: ahead }, (_, i) => `${match[1]}_${current + i + 1}.atom`);
};

// Envuelve `fetchText` para descargar por adelantado las páginas siguientes probables mientras se baja la actual.
// El servidor limita la velocidad por conexión (~45 KB/s, unos 5 min por página de 15 MB) y no admite compresión
// ni rangos, así que varias páginas a la vez es la única forma de ir más rápido.
// Lo adelantado solo se usa si el enlace `next` real pide justo esa URL y la respuesta es un feed (una página que no
// existe devuelve HTML con HTTP 200); si no, se descarga con normalidad. El recorrido es el mismo que sin adelantar.
//   speculate(url, signal) -> Promise<string>   descarga sin reintentos ni log, cancelable
// `stop()` cancela lo que siga en curso (sin él, el proceso no terminaría hasta acabar esas descargas).
export const withPrefetch = (fetchText, { speculate, ahead = 2 }) => {
  const controller = new AbortController();
  const pending = new Map();
  const fetchPage = async (url) => {
    const prefetched = pending.get(url);
    pending.delete(url);
    for (const guess of nextPageGuesses(url, ahead)) {
      if (!pending.has(guess) && !controller.signal.aborted) {
        const promise = speculate(guess, controller.signal);
        promise.catch(() => {}); // si falla y nadie la pide, no es un error
        pending.set(guess, promise);
      }
    }
    if (prefetched) {
      const text = await prefetched.catch(() => null);
      if (text?.includes('<feed')) return text;
    }
    return fetchText(url);
  };
  fetchPage.stop = () => controller.abort();
  return fetchPage;
};
