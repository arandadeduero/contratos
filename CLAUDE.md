# contratacion-estado

Descarga los anuncios de contratación del Ayuntamiento de Aranda de Duero (Plataforma de Contratación del Sector
Público), los guarda en `dump/` y publica una página de transparencia en GitHub Pages.

## Comandos

- `npm run fetch`: descarga los anuncios nuevos del Ayuntamiento a `dump/` (avisa por email si `SEND_EMAILS=1`).
- `npm run build:site`: genera `transparencia/index.html` desde `dump/` y `template.html`.
- `dump/aperturas.json`: fechas de apertura de ofertas de todas las licitaciones (las escribe `npm run fetch`
  leyendo la ficha web: el feed no las trae). De él sale `docs/aperturas.ics` (calendario), que `build:site` genera en
  `transparencia/aperturas.ics` y el nocturno copia a `docs/`. Hay 5 .ics (`aperturas` completo, `mesas`, `plazos`,
  `adjudicaciones`, `vencimientos`), definidos en `CALENDARS` de `lib/ics.js`; también `feed.xml` (Atom) y `rss.xml`.
- `npm run lint` y `npm test` (ava + c8): deben pasar antes de commitear.

## Convenciones

- Se trabaja y se hace push directo a `main`, sin ramas de feature. Hacer `git fetch` antes de empujar y
  `git rebase origin/main` si hay algo nuevo (el workflow nocturno también sube commits). Nunca `--force`.
- Los commits terminan con el trailer `Co-Authored-By: Claude <noreply@anthropic.com>`.
- Tras cambiar `transparencia/template.html` o `extract.js`, reconstruir y **commitear siempre `docs/index.html`**
  (`npm run build:site` y copiar `transparencia/index.html` a `docs/index.html`).
- Nunca imprimir ni escribir credenciales ni tokens. El correo sale de Microsoft 365 (`no-reply@arandadeduero.es`) por
  Graph con un token OIDC de GitHub canjeado en Entra ID (`lib/graph.js`): no hay secretos de correo, pero el job
  necesita `permissions: id-token: write`. Configuración del inquilino en `README.md`, «Correo». Los destinatarios son
  la variable de repositorio `NOTIFY_TO` (no es un secreto) y van siempre en CCO.
- Al transferir el repo a la organización oficial, actualizar `SITE_URL`/`REPO_URL` en `transparencia/site.js` (única fuente
  para el template y el build) y las URLs de `README.md` (Markdown, no puede importarlas; un test comprueba que coinciden).
  Revisar además `.github/` y la variable `NOTIFY_TO` por si dependen del repo. La credencial federada de Entra ID
  lleva los IDs de organización y repositorio en el sujeto: si cambian, hay que actualizarla o el correo falla.
- Los contratos se asignan a la corporación que los sacó: licitaciones por fecha de publicación del anuncio y
  contratos menores por fecha de adjudicación.

La página `/datos` (datos abiertos) se genera con `transparencia/datos.html` y `lib/datos.js`.

- La página no pide nada externo hasta que se acepta la analítica (Google Analytics con consentimiento): `GA_ID` y la
  clave de consentimiento están en `transparencia/site.js`, y el tiempo de re-pregunta tras rechazar es
  `DENIED_TTL_DAYS` (4 días) en ese mismo fichero. El script y el aviso (`transparencia/analytics.{js,css,html}`)
  se inyectan en la principal y en `/datos`; Google solo puede aparecer dentro de `loadGa()`.

## Pipeline

- `.github/workflows/nightly.yml` (02:17, 05:43, 14:17 y 15:17 UTC; GitHub no garantiza los disparos programados,
  por eso hay varios, y los de mediodía recogen lo publicado por la mañana):
  descarga, build, commit de `dump/` y `docs/`, y despliegue de Pages. La descarga guarda un punto de control en
  `dump/.state.json` (hasta dónde llegó en el feed de toda España) para recorrer solo lo nuevo; el servidor de la
  Plataforma es lento (minutos por página) y no hay que quitar el límite de tiempo por petición ni el punto de control.
  El punto de control guarda también la huella de la primera página de cada feed (`heads`): si no ha cambiado desde la
  última descarga completa, no se pide ninguna página más (sin ella se releían las 24 h de margen en cada ejecución).
  El servidor limita a ~45 KB/s por conexión y no comprime ni admite rangos: `withPrefetch` (`lib/http.js`) baja por
  adelantado las 2 páginas siguientes probables (`..._AAAAMMDD_HHMMSS_N.atom`, patrón no documentado) y solo las usa
  si el enlace `next` real las pide. Cada intento de descarga del nocturno tiene 2 h (`timeout 2h`).
  El nocturno reintenta hasta 3 veces (descarga y `git push`, con espera creciente) sin enviar correos duplicados ni de
  fallo: cada intento parte del `dump/` del último commit y el job escribe un marcador (`DIGEST_SENT_FILE`, fuera del
  repo) al enviar el resumen para que un reintento no lo repita. Si fallan los 3, el job falla como siempre.
- `.github/workflows/pages.yml`: publica `docs/` en cada push a `main` que lo cambie, o cuando lo invoca el nocturno.
- `.github/workflows/test.yml`: lint y tests en cada push y pull request.
- `.github/workflows/test-email.yml`: manual. Manda un correo de prueba por Microsoft 365 (remitente por defecto
  `no-reply@arandadeduero.es`; solo desde `main`, que es lo que acepta la credencial federada). Los logs de Actions son públicos, así que el destinatario
  no se escribe en el repo ni en el log: `gh variable set TEST_TO --body "<dirección>"`,
  `gh workflow run test-email.yml` y después `gh variable delete TEST_TO`. Con `-f muestra=true` envía en su lugar
  la muestra del aviso real (asunto con `[MUESTRA]`, HTML con los últimos anuncios reales del `dump/`,
  `lib/muestra.js`) y el log solo muestra el `request-id` de Graph. El envío solo funciona en Actions, no en local.

## Qué NO se actualiza solo (recordárselo al usuario)

La página de GitHub Pages **sí** se actualiza sola (cada noche y en cada push que cambie `docs/`).
**No** se actualizan solos:

1. **Las cifras y análisis dados en una conversación** (comparativas entre mandatos, totales, rankings): son una
   foto de la fecha en que se calcularon.
2. **Los textos fijos de la página**: umbrales legales, fechas de constitución de las
   corporaciones. Solo cambian si se editan en `template.html`.

(El artefacto de claude.ai que existía se borró a petición del usuario; no hay otra copia publicada.)

**Regla:** al dar cifras o análisis, recuérdale al usuario en una línea que son una foto de la fecha de los datos y
que puede pedirte recalcularlos con los últimos datos.

Cuando lo pida: `git pull --rebase origin main` (trae los datos de la noche), `npm run build:site`, copiar a
`docs/index.html` y volver a calcular el análisis.

## Agent skills

### Issue tracker

Issues live in GitHub Issues for this repo (uses `gh` CLI). See `docs/agents/issue-tracker.md`.

### Domain docs

Single-context layout (one `CONTEXT.md` + `docs/adr/` at repo root). See `docs/agents/domain.md`.
