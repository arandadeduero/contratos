// El trabajo nocturno: descargar anuncios nuevos, consultar sus aperturas y avisar por email.
// index.js solo lo invoca; las dependencias externas (red, correo, entorno) se inyectan para poder probarlo sin red.
import { XMLParser } from 'fast-xml-parser';
import { access, readFile, writeFile } from 'fs/promises';
import { join } from 'path';

import { readAperturas, syncAperturas, writeAperturas } from './aperturas.js';
import { isFromAyuntamiento } from './ayuntamiento.js';
import { previousVersion } from './changes.js';
import { crawl, newestTimestamp } from './crawler.js';
import { fetchText as httpFetchText, withPrefetch } from './http.js';
import { loadMailConfig, sendDigest } from './notify.js';

export const FEEDS = [
  { sfx: 'licitaciones', url: 'https://contrataciondelsectorpublico.gob.es/sindicacion/sindicacion_643/licitacionesPerfilesContratanteCompleto3.atom' },
  { sfx: 'menores', url: 'https://contrataciondelsectorpublico.gob.es/sindicacion/sindicacion_1143/contratosMenoresPerfilesContratantes.atom' },
];

const parser = new XMLParser({ ignoreAttributes: false });

// Margen sobre el punto de control: los anuncios pueden llegar al feed con retraso
export const SAFETY_MARGIN_MS = 24 * 3600 * 1000;

// Punto de control: hasta qué fecha del feed se llegó en la última ejecución completa. Se guarda en dump/ para que
// el commit nocturno lo conserve. Así cada noche solo se recorre lo publicado desde entonces, haya o no novedades
// del Ayuntamiento (el feed es de toda España y sin esto habría que recorrerlo hasta el último contrato conocido).
// `heads` guarda además la huella de la primera página de cada feed: si no ha cambiado, no se recorre nada más.
const readState = async (file) => {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return {};
  }
};

// Marcador de "el resumen ya se envió en esta ejecución del workflow" (ruta en DIGEST_SENT_FILE, fuera del repo).
// El nocturno reintenta el job si falla; sin marcador, un reintento volvería a mandar el correo. Solo contiene una
// palabra fija: ni destinatarios ni datos personales.
const fileExists = async (file) => access(file).then(() => true, () => false);

// Devuelve { created, aperturasChecked, sent }.
export const runJob = async ({
  env = process.env,
  dumpDir,
  feeds = FEEDS,
  fetchText = (u) => httpFetchText(u, { log: console.log }),
  // páginas del feed descargadas por adelantado (ver withPrefetch): un solo intento y sin log
  speculate = (u, signal) => httpFetchText(u, { attempts: 1, signal }),
  createClient,
  log = console.log,
  warn = console.error,
}) => {
  // La configuración del aviso por email se valida antes de descargar nada: si es incorrecta, el job falla.
  // (Ver lib/notify.js para las variables de entorno. Nunca se imprimen credenciales ni destinatarios.)
  const mail = loadMailConfig(env);

  const created = [];
  const stateFile = join(dumpDir, '.state.json');
  const state = await readState(stateFile);
  const nextState = { ...state, heads: { ...state.heads } };
  // Los feeds son independientes: se descargan a la vez (cada petición tarda minutos con el servidor lento).
  const fetchPage = withPrefetch(fetchText, { speculate });
  await Promise.all(feeds.map(async ({ sfx, url }) => {
    // Solo se guardan los anuncios cuyo contratante es el Ayuntamiento de Aranda de Duero
    // (Alcaldía, Junta de Gobierno o Pleno): el mismo criterio que usa transparencia/extract.js.
    // sin punto de control (primera vez), se usa la versión más reciente guardada
    const since = state[sfx] ?? await newestTimestamp(join(dumpDir, sfx));
    const stats = await crawl({
      url,
      sfx,
      dumpDir,
      stopBefore: since === null ? null : since - SAFETY_MARGIN_MS,
      // con punto de control solo corta la fecha: parar en el primer fichero ya conocido dejaría sin recorrer el
      // margen, y un anuncio llegado con retraso al feed (más antiguo que uno ya descargado) se perdería
      maxSeen: since === null ? 1 : Infinity,
      // sin punto de control no vale la huella: hay que recorrer hasta el primer fichero conocido
      knownHead: since === null ? null : state.heads?.[sfx] ?? null,
      fetchText: fetchPage,
      parseXml: (xml) => parser.parse(xml),
      isWanted: isFromAyuntamiento,
      onNew: async (entry) => { created.push({ entry, sfx }); },
      log,
    });
    if (stats.newestSeen !== null) nextState[sfx] = Math.max(stats.newestSeen, state[sfx] ?? 0);
    nextState.heads[sfx] = stats.head;
  })).finally(fetchPage.stop);
  // solo si todos los feeds se recorrieron sin error
  await writeFile(stateFile, `${JSON.stringify(nextState, null, 2)}\n`);
  log(`Finished. New files written: ${created.length}`);

  // Aperturas de ofertas (ficha web). Es secundario: si la web falla, no se pierde el aviso de anuncios nuevos;
  // las fichas pendientes se reintentan en la siguiente ejecución.
  const aperturas = await readAperturas(dumpDir);
  let openingChanges = new Map();
  let aperturasChecked = 0;
  try {
    const sync = await syncAperturas({
      dumpDir,
      store: aperturas,
      fetchText,
      onUpdate: () => writeAperturas(dumpDir, aperturas),
      log,
    });
    openingChanges = sync.changes;
    aperturasChecked = sync.checked;
    await writeAperturas(dumpDir, aperturas);
    log(`Aperturas: ${sync.checked} licitación(es) consultada(s).`);
  } catch (error) {
    warn('No se pudieron actualizar las aperturas:', error.message);
  }

  let sent = 0;
  const markerFile = env.DIGEST_SENT_FILE;
  if (mail.enabled && created.length > 0 && markerFile && await fileExists(markerFile)) {
    log('El resumen ya se envió en un intento anterior: no se vuelve a enviar.');
  } else if (mail.enabled && created.length > 0) {
    const client = createClient(mail);
    // Versión anterior de cada anuncio (ya con todo descargado), para indicar qué ha cambiado
    const previous = new Map();
    for (const { entry, sfx } of created) previous.set(entry, await previousVersion(dumpDir, sfx, entry));
    sent = await sendDigest({
      config: mail,
      entries: created.map((c) => c.entry),
      client,
      previousOf: (e) => previous.get(e),
      openingsOf: (e) => {
        const id = `${e.id}`.split('/').pop();
        return aperturas[id] ? { events: aperturas[id].events, previous: openingChanges.get(id)?.previous ?? null } : null;
      },
    });
    if (markerFile) await writeFile(markerFile, 'enviado\n');
    log(`Aviso por email enviado: ${sent} mensaje(s) a ${mail.recipients.length} destinatario(s) en CCO.`);
  } else if (mail.enabled) {
    log('Sin anuncios nuevos: no se envía aviso.');
  }

  return { created: created.length, aperturasChecked, sent };
};
