# Cazurronics fuera de Vercel: servidor propio

Estado a 29-12-2026: Vercel paró la web (402 `DEPLOYMENT_DISABLED`) por pasar de las 4 h de «Fluid Active CPU» del plan gratis. Vuelve sola el 28-01-2027. Esta guía es para tenerla en marcha antes, sin pagar, en una máquina nuestra. **Nada de esto toca Vercel ni el dominio hasta el último paso**, y ese paso se deshace cambiando un registro DNS.

## Qué gastaba la CPU (medido)

`npx vite-node scripts/medir-cpu.mjs` lo repite cuando quieras, sin gastar nada.

| Qué | Antes | Ahora |
| --- | --- | --- |
| Montar `/agenda-leon` (agenda mediana: 40 sueltos/día, 150 de varios días) | 4,6 s de CPU | 0,13 s |
| Un turno del barrido al juntar lo nuevo con la agenda | 5,7 s | 0,18 s |
| Lo mismo con agenda grande (80 / 300) | 18 s y 22 s | 0,5 s y 0,6 s |
| Baliza de visita, aviso CSP, sondeo de votos | 2–4 ms | igual |
| Imagen al compartir un plan | 0,43 s | igual |

La causa: `mismoEvento` (src/lib/agenda.js) recalculaba palabras, pueblo, zona y tipo de los dos eventos en cada comparación, y quitar repetidos compara todos con todos. Lo usan los 60 crons de `vercel.json` y todas las páginas de agenda cada vez que se regeneran (30–60 min). Ahora cada evento se prepara una vez. Comprobado sobre 490.000 parejas: da exactamente lo mismo que antes.

No se pudo ver el panel de uso de Vercel (pide iniciar sesión), así que el reparto exacto por ruta está sin confirmar. Mirarlo en Vercel → Usage → Fluid Active CPU.

## Qué hay en esta rama (`vercel-cpu`)

- `src/lib/agenda.js`: el arreglo de CPU. Vale igual en Vercel.
- `Dockerfile`, `docker-compose.yml`, `.dockerignore`: la web en un contenedor con tope de 1 CPU y 768 MB, y solo escucha en `127.0.0.1:3111`.
- `scripts/cron-propio.mjs`: hace de crons de Vercel leyendo `vercel.json` (mismas horas UTC, misma clave).
- `next.config.mjs`: `SALIDA_PROPIA=1` activa el empaquetado para servidor. Sin esa variable (Vercel) no cambia nada.

Probado en local con `node .next/standalone/server.js`: portada, planner, despensa, agenda, finde, sitemap, panel, liga, un plan real con IA y Google Places, plan compartido con votos e imagen, crons con clave (y 401 sin ella) y cabeceras de seguridad. Usa unos 110–150 MB de memoria. **Sin probar:** la imagen de Docker (esta máquina no tiene Docker), Redis de producción, Supabase, Telegram, Resend y Claude (sus claves solo están en Vercel).

## Pasos

1. **Variables.** En Vercel → Settings → Environment Variables (se puede entrar con la web parada) copiar las de Production a `despliegue/produccion.env` en el servidor (`NOMBRE=valor`, uno por línea). Ese archivo no va a git. Nombres que usa el código: `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_MAPS_API_KEY`, `STREET_VIEW_API_KEY`, `KV_REST_API_URL`, `KV_REST_API_TOKEN` (o `UPSTASH_REDIS_REST_*`), `PANEL_CLAVE`, `NEGOCIOS_SECRETO`, `CRON_SECRET`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY` / `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_PUBLISHABLE_KEY` / `SUPABASE_ANON_KEY`, `TELEGRAM_TOKEN`, `TELEGRAM_CHAT_ID`, `TELEGRAM_SECRETO`, `RESEND_API_KEY`, `AVISO_EMAIL`, `AVISO_DE`, `LIGA_SMTP_USUARIO`, `INSTAGRAM_TOKEN`, `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_GAS_BUSINESS_URL` y los topes que haya puestos (`PLANES_*`, `GASTO_*`, `FOTOS_MAX_DIA`, `DESPENSA_*`, `IA_PLANES`, `CLAUDE_*`, `GEMINI_PENSAMIENTO`…). No poner `VERCEL`.
2. **Arrancar en pruebas** (sin tocar el dominio): `docker compose up -d --build web` y abrir `http://127.0.0.1:3111`. Los datos son los mismos de siempre: siguen en Upstash y Supabase, no se mueve nada.
3. **Comprobar** ahí: montar un plan, compartirlo y votar, `/agenda-leon` con eventos, `/panel` con la clave, y un cron barato: `docker compose run --rm cron node cron/cron-propio.mjs cron/vercel.json --ya /api/captacion/aviso`.
4. **Crons:** `docker compose up -d cron`. Con Vercel parado no hay riesgo de que corran dos veces.
5. **Salir a internet** (lo aprueba Alejandro). Dos caminos:
   - *Túnel de Cloudflare* (gratis, sin abrir puertos): hace falta cuenta de Cloudflare y pasar el DNS de `cazurronics.es` de Strato a Cloudflare. Token en `TUNNEL_TOKEN` y `docker compose --profile tunel up -d`.
   - *Sin Cloudflare*: si el servidor tiene IP fija, un proxy con HTTPS (Caddy) delante y cambiar en Strato el registro de `www`.
6. **Telegram:** el bot llama a `https://www.cazurronics.es/api/telegram`; al mantener el dominio no hay que tocarlo.

## Antes de cambiar el DNS: apuntar lo que hay

Hoy: DNS en Strato (`docks11.rzone.de`, `shades13.rzone.de`), `www.cazurronics.es` → CNAME `cname.vercel-dns.com`. Guardar captura de todos los registros de Strato (también los del correo) antes de tocar.

## Volver atrás

- DNS: poner otra vez `www` → `cname.vercel-dns.com` (y los servidores de nombres de Strato si se cambiaron). Vercel conserva el proyecto, el dominio y las variables.
- Servidor: `docker compose down`. No borra datos (no guarda ninguno).
- Código: esta rama no está fusionada; `main` y producción siguen como estaban.

## Ojo

- Detrás del túnel la IP de la gente llega en `X-Forwarded-For`. Comprobar en pruebas que el tope de 3 planes por hora cuenta por persona y no a todos juntos.
- Vercel guardaba 30 días las fotos de `/api/foto`. Con Cloudflare delante, activar caché para esa ruta; sin ella, cada foto vuelve a pedirse a Google (tope `FOTOS_MAX_DIA`).
- El plan gratis de Vercel no admite uso comercial; la web tiene parte de negocios.
