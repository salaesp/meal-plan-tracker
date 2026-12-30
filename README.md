# Mi plan de comidas

PWA para marcar cada día si respetaste el plan nutricional. Ingreso con Google. El registro
(planes y días) se guarda en el dispositivo (`localStorage`) y, con sesión iniciada, también en D1
(`/api/data`, un JSON por usuario), que es la fuente de verdad; `localStorage` es una caché por cuenta. Al abrir se fusiona por
día, gana la modificación más reciente. La IA (Claude o, sin clave, Cloudflare Workers AI) se usa solo para leer un plan
nuevo.

> **No abrir al público todavía.** Faltan política de privacidad,
> borrado de cuenta y límites de uso de IA. Mantener la pantalla de consentimiento de Google en
> modo de prueba.

## Desarrollo

```bash
pnpm install
cp .dev.vars.example .dev.vars   # completar
pnpm dev:api                     # Worker + D1 local en :8788
pnpm dev                         # front en :5173 (redirige /api a :8788)
pnpm check                       # tipos, tests y build
```

- `pnpm dev:api` arma el build y aplica las migraciones locales. Sin `ANTHROPIC_API_KEY` usa
  Workers AI remoto: requiere `wrangler login` y consume cuota al analizar un plan.
- Sin credenciales de Google, `pnpm dev` ofrece "Entrar sin cuenta (solo desarrollo)". Ese acceso
  no existe en el build de producción y no da acceso a la API.

## Google OAuth

1. Google Cloud → APIs y servicios → Pantalla de consentimiento (externa, en modo de prueba, con tu
   email como usuario de prueba).
2. Credenciales → Crear ID de cliente OAuth → Aplicación web.
3. URI de redirección autorizadas: `http://localhost:5173/api/auth/callback/google` y
   `https://meal-plan-tracker.salaesp.workers.dev/api/auth/callback/google`.
4. Copiar el ID y el secreto en `.dev.vars` (local) y como secretos en Cloudflare (producción).

## Primer deploy (Cloudflare Workers)

La app queda en `https://meal-plan-tracker.salaesp.workers.dev`.

1. `pnpm exec wrangler login`
2. `pnpm exec wrangler d1 create meal-plan-tracker`, pegar el `database_id` en `wrangler.jsonc`
   (si ofrece agregarlo solo, responder que no) y subir el cambio.
3. Cargar los secretos, uno por comando:
   `pnpm exec wrangler secret put BETTER_AUTH_SECRET` (aleatorio: `openssl rand -base64 32`),
   `GOOGLE_CLIENT_ID` y `GOOGLE_CLIENT_SECRET`. `BETTER_AUTH_URL` ya está en `wrangler.jsonc`.
   Opcional: `ANTHROPIC_API_KEY`, para importar planes con Claude.
4. Publicar:
   - **Desde GitHub (Workers Builds):** rama `main`, build command `pnpm build`, deploy command
     `pnpm run deploy:ci` (aplica migraciones y publica).
   - **Desde la compu:** `pnpm run deploy` (con `run`: `pnpm deploy` es otro comando).
5. Abrir la URL en Chrome de Android → menú → **Instalar app**.

## Comidas incompletas y compensación

"Parecido" en una comida principal abre el desglose por partes (las secciones del plan): igual,
parecido (con qué se comió, opcional) o no. De ahí sale el estado de la comida (`src/domain/parts.ts`).
Lo que no se comió aparece en Hoy para compensar, con opciones del propio plan: una colación libre o
sumarlo a una comida que falta (`src/domain/compensate.ts`). La bebida y los condimentos no se
compensan. Compensar no cambia el estado ni el cumplimiento.

`src/domain/equivalences.ts` tiene las equivalencias aproximadas con las que se decide si una opción
cubre todo o una parte. Son internas y no reemplazan a la nutricionista.

## Recordatorios

Notificaciones Web Push, opcionales y por dispositivo (Ajustes → Recordatorios). Solo avisan lo que
quedó sin marcar:

- **Mínimo:** cierre del día (hora a elección, 22:30 por defecto) si falta alguna comida, el agua o
  los suplementos.
- **Normal:** además, 1 h después de cada comida principal sin marcar (como mucho 2 por día; la que
  cae cerca del cierre queda para ese aviso). Se marca desde la notificación ("Según el plan" o "Más
  o menos"); tocarla abre la comida.
- Nada antes de las 8, una sola notificación a la vez (la nueva reemplaza a la anterior) y, si no
  se registró nada en 3 días, deja de avisar hasta que se vuelva a usar.

La tarea programada del Worker corre cada 30 minutos entre las 7 y las 23:30 de Argentina
(`triggers` en `wrangler.jsonc`, en UTC) y decide qué mandar (`src/domain/reminders.ts`). El
servicio de push solo acepta los servicios de los navegadores conocidos. En iPhone requiere la app
agregada a la pantalla de inicio.

Para activarlos: `pnpm push:keys` y cargar `VAPID_PUBLIC_KEY` y `VAPID_PRIVATE_KEY` como secretos
(`wrangler secret put`) o en `.dev.vars`. `VAPID_SUBJECT` es opcional (por defecto, la URL de la
app). Si se cambian las claves, cada dispositivo tiene que volver a activarlos.

Para diagnosticar, Ajustes → Recordatorios → **Mandar una de prueba** envía un aviso al instante,
sin las reglas de cuándo corresponde; si el servicio de push lo rechaza, muestra su respuesta.

## Actualizaciones

Cada build publica `/version.json` (commit + fecha) y lleva esa misma versión adentro. La app
instalada busca un service worker nuevo al abrir, al volver a primer plano y cada hora, y lo
aplica sola recargando solo cuando no interrumpe: en segundo plano o al volver a la app antes de
tocar nada. El service worker nuevo se activa solo al instalarse, así que si iOS congela o cierra
la app, al reabrirla ya carga la versión nueva. Si el servidor tiene otra versión y el service
worker no la trajo, recarga y, si no alcanza, borra la caché y recarga (una vez cada paso por
versión; los datos no se tocan). La versión se ve al pie de Ajustes (`src/update.ts`).

## Seguridad

- Todo `/api/*` exige sesión salvo `/api/auth/*`, el MCP (`/api/mcp`, con su propio token) y
  `/api/oauth/*` (registro y canje de tokens del conector) (`worker/index.ts`).
- Los intentos de ingreso tienen límite guardado en D1.
- Secretos solo en `.dev.vars` y en Cloudflare, nunca en el repositorio.

## Conector MCP (Claude, Gemini y otros)

Claude, Gemini CLI u otro cliente MCP puede leer y cargar el registro (comidas, agua, suplementos y
entrenamiento) como conector remoto, entrando con la misma cuenta de Google de la app.

- **Conectar:** en la app, Ajustes → Claude → **Agregar a Claude** abre claude.ai con el conector
  ya cargado (nombre `meal-tracker` y la dirección), igual que en Gastienzos: se toca Agregar y
  después Conectar. Ahí mismo está el comando para Claude Code y la dirección para copiar. A mano:
  en Claude, Ajustes → Conectores → Agregar conector personalizado, con
  `https://meal-plan-tracker.salaesp.workers.dev/api/mcp`. Cada conexión pasa por Google para
  elegir la cuenta (aunque la app ya tenga sesión) y después pide confirmar.
- **Gemini CLI:** en `~/.gemini/settings.json`, dentro de `mcpServers`:
  `"meal-tracker": { "httpUrl": "https://meal-plan-tracker.salaesp.workers.dev/api/mcp" }`. Al
  arrancar avisa que hace falta autenticar: `/mcp auth meal-tracker` abre el navegador con Google.
  Gemini busca la metadata con un `HEAD` al MCP, por eso cualquier método sin token responde 401.
- **Cómo funciona:** OAuth 2.1 mínimo encima del login de la app, como en gastos-app: registro
  dinámico de clientes, PKCE S256 obligatorio, ingreso con Google si el de la sesión tiene más de
  10 minutos, pantalla de confirmación (solo acepta el POST desde
  la misma app) y tokens opacos guardados con hash (acceso y renovación, que rotan juntos). Como
  mucho 20 conexiones por cuenta (`worker/oauth.ts`, `migrations/0004_mcp_oauth.sql`).
- **Herramientas** (`worker/mcp.ts`): `get_day`, `list_days`, `get_summary`, `get_plan`,
  `set_meal_status`, `add_meal`, `remove_added_meal`, `add_water`, `set_water`,
  `set_supplement_taken`, `add_supplement`, `remove_supplement` y `set_trained`. Usan las mismas
  funciones de `src/domain/tracking.ts` que la app, así lo que carga Claude se fusiona con los
  dispositivos por campo. No se cargan días futuros. La zona horaria de "hoy" es
  `MCP_TIME_ZONE` (por defecto `America/Argentina/Buenos_Aires`).
- **Desconectar:** Ajustes → Claude lista las conexiones; borrar una corta su acceso y su
  renovación al instante.
- Requiere haber abierto la app con sesión al menos una vez (para que haya datos guardados) y la
  migración `0004` aplicada. Ojo: el deploy automático de Workers Builds no aplica migraciones;
  hay que correr `pnpm db:remote` aparte (o usar `pnpm run deploy:ci` como comando de deploy).

## Primer uso

Sin datos guardados (o solo con el ejemplo sin tocar) se muestra la bienvenida: cargar el plan (IA,
a mano, ejemplo o backup) y elegir horarios. Los horarios se editan después en Plan.

## Carga de planes

PDF con texto (máx. 5 MB) o texto pegado (máx. 30.000 caracteres). El borrador se revisa antes de
activarse y rige desde ese día; los días anteriores conservan su plan. El PDF se lee en el
dispositivo con pdf.js y solo el texto llega a la IA, sin las líneas de contacto. PDFs escaneados y
colores del documento no se interpretan.

Con el secreto `ANTHROPIC_API_KEY` se usa Claude y se descuenta del crédito de esa
cuenta; conviene ponerle un límite de gasto en la consola. Sin la clave se usa Workers AI.
`CLAUDE_MODEL` (`sonnet` = siempre el más nuevo, o un id exacto) y `CLAUDE_EFFORT` se cambian en
`wrangler.jsonc`: un cambio hecho en el panel de Cloudflare se pisa en el próximo deploy.

Workers AI: `gpt-oss-120b`. Medido con un plan de 5 páginas: unos 35 segundos y 600 neurons por carga,
sobre 10.000 gratis por día.

## Estructura

- `src/domain/` — plan, registro diario, semana y validación (sin UI).
- `src/data/seedPlan.ts` — plan de ejemplo genérico.
- `src/auth/` — ingreso y estado de sesión.
- `worker/`, `migrations/` — autenticación, API, recordatorios y base D1.
- `src/sw.ts` — service worker: offline y notificaciones.
- `src/screens/` — Hoy, detalle, Semana, Plan y revisión.
- `worker/parse-plan.ts` — extracción con Claude o Workers AI.
- `worker/mcp.ts`, `worker/oauth.ts` — conector MCP para Claude y su OAuth.
