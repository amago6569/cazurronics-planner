# Cazurronics sin pagar Vercel Pro: dónde alojarla

Estado a 29-12-2026. Vercel tiene la web parada (402 `DEPLOYMENT_DISABLED`) por pasar de las 4 h de «Active CPU» del plan gratis. **Regla de Alejandro (29-12-2026): ningún ordenador suyo aloja la web, ni crons ni backend; son solo para el juego.** La web va en un host gestionado. Nada de lo de aquí toca Vercel, el DNS ni los datos.

## Lo que hay que saber de la pausa de Vercel

Según su documentación ([precios de Functions](https://vercel.com/docs/functions/usage-and-pricing), [plan Hobby](https://vercel.com/docs/plans/hobby)):

- Hay que esperar 30 días para volver a usar lo que se pasó, pero **el equipo pausado no se reanuda solo** al cumplirse: «stay paused until you take action». Las salidas que dan son escribir a soporte o pasar los proyectos a un equipo Pro.
- En un equipo pausado no se puede empezar la prueba gratis de Pro.
- Pro: 20 $/mes por persona, con ese importe como crédito de uso. El procesador se paga aparte a 0,177 $/h en París; con el arreglo de esta rama serían céntimos.

## Qué gastaba el procesador (medido)

`npx vite-node scripts/medir-cpu.mjs` lo repite sin gastar nada.

| Qué (agenda mediana: 40 sueltos/día, 150 de varios días) | Antes | Ahora |
| --- | --- | --- |
| Montar `/agenda-leon` | 4,6 s de CPU | 0,13 s |
| Un turno del barrido al juntar lo nuevo con la agenda | 5,7 s | 0,18 s |
| Baliza de visita, aviso CSP, sondeo de votos | 2–4 ms | igual |

`mismoEvento` (src/lib/agenda.js) recalculaba todo de los dos eventos en cada comparación; ahora cada evento se prepara una vez. Mismo resultado en 490.000 parejas. Lo usan los 60 crons y las páginas de agenda. El reparto real por ruta está sin confirmar: el panel de uso de Vercel pide iniciar sesión.

## Hosts mirados

Requisitos: Next.js 16 con servidor Node, dominio propio, uso comercial, peticiones de IA de hasta 60 s, 60 crons, Redis de Upstash y Supabase por HTTP (valen en cualquiera), variables secretas.

| Host | Gratis | Encaja | Pegas |
| --- | --- | --- | --- |
| **Google Cloud Run** + 1 tarea de Cloud Scheduler | 180.000 s de vCPU, 360.000 GiB-s y 2 M de peticiones al mes; 3 tareas programadas | Sí: contenedor, peticiones de hasta 60 min, dominio propio | No es un tope duro: pasado lo gratis, cobra. Pide cuenta de facturación con tarjeta. La salida de datos desde Europa se paga (céntimos por GB) |
| **Netlify Free** | 300 créditos/mes, tope duro; uso comercial permitido | Funciones de 60 s; tareas programadas de 30 s | Se queda corto: cada publicación son 15 créditos, el cómputo 10 por GB-hora de reloj (no de CPU) y el tráfico 20 por GB. Al agotarse, la web se para hasta el mes siguiente |
| **Netlify Personal** | 9 $/mes, 1.000 créditos | Lo mismo, con margen | De pago. Sin probar el adaptador con Next 16.4 |
| **Cloudflare Workers Free** | 100.000 peticiones/día | No | 10 ms de CPU por petición: no da para montar páginas ni planes |
| **Cloudflare Workers Paid** | 5 $/mes | Dudoso | Exige pasar el DNS a Cloudflare; `nodemailer` y el tamaño del paquete sin comprobar |
| **Render Free** | 750 h/mes | No | Se duerme a los 15 min sin visitas y tarda ~1 min en despertar; los crons se pagan aparte |
| **Render de pago** | 7 $/mes | Sí | De pago |
| **Vercel Pro** | 20 $/mes | Sí, sin migrar nada | Lo que se quiere evitar |

Fuentes: [precios de Cloud Run](https://cloud.google.com/run/pricing), [gratis en Google Cloud](https://docs.cloud.google.com/free/docs/free-cloud-features), [precios de Cloud Scheduler](https://cloud.google.com/scheduler/pricing), [dominios en Cloud Run](https://docs.cloud.google.com/run/docs/mapping-custom-domains), [créditos de Netlify](https://docs.netlify.com/manage/billing/billing-for-credit-based-plans/how-credits-work/), [precios de Netlify](https://www.netlify.com/pricing/), [límites de funciones de Netlify](https://docs.netlify.com/build/functions/configuration/), [límites de Workers](https://developers.cloudflare.com/workers/platform/limits/), [Render gratis](https://render.com/docs/free).

## Recomendación

1. **Cloud Run** (región europea) como candidato. Cuenta gorda, sin datos reales de tráfico: 43 crons al día de unos 30 s más los planes y las páginas son unos 75.000 s de vCPU al mes con 1 vCPU y 512 MB, menos de la mitad de lo gratis. Coste esperado: 0 € más céntimos de tráfico. Con alerta de presupuesto a 1 €.
2. Si se prefiere tope duro y cero sorpresas: **Netlify Personal**, 9 $/mes.
3. En paralelo, y gratis: **escribir a soporte de Vercel** para que reanuden el equipo cuando pasen los 30 días, contando que el consumo ya está arreglado. No garantiza nada y no es inmediato.

## Qué hay preparado en la rama `vercel-cpu`

- `src/lib/agenda.js`: el arreglo de CPU. Vale en cualquier host, también en Vercel.
- `Dockerfile` y `SALIDA_PROPIA=1` en `next.config.mjs`: la web en un contenedor (lo que pide Cloud Run o Render). Sin esa variable no cambia nada.
- `/api/cron` (`src/lib/cronAgrupado.js`): **los 60 crons en una sola tarea**. El host llama cada 5 minutos (`*/5 * * * *`) con `Authorization: Bearer CRON_SECRET` y de ahí salen los de `vercel.json` que tocan. En Vercel contesta 409 y no hace nada. `?probar=1` enseña qué lanzaría; `?solo=/api/…` lanza uno.

Probado en este PC solo como comprobación (compilado en modo contenedor y arrancado con `node`, luego parado): portada, planner, despensa, agenda, finde, sitemap, panel, liga, un plan real con IA y Google Places, plan compartido con votos e imagen, y el cron agrupado (401 sin clave, despacho real de un cron barato). Usa 110–150 MB. **Sin probar:** la imagen de Docker, el despliegue en Cloud Run, y Redis, Supabase, Telegram, Resend y Claude de producción (sus claves solo están en Vercel).

## Pasos, cada uno con el visto bueno de Alejandro

1. Elegir host. Para Cloud Run: decir en qué cuenta de Google Cloud (la de las claves de Maps y Gemini ya tiene facturación) y autorizar crear el proyecto. No se crea ninguna cuenta nueva sin permiso.
2. Desplegar en una dirección de prueba del host (`….run.app`), sin dominio. Las variables se copian a mano de Vercel → Settings → Environment Variables al gestor de secretos del host; no pasan por git ni por el chat. No poner `VERCEL`; sí `NEXT_PUBLIC_SITE_URL`.
3. Comprobar ahí: plan con IA, compartir y votar, agenda con eventos reales, panel, `/api/cron?probar=1` y un cron barato con `?solo=`. Mirar que el tope de 3 planes por hora cuenta por persona (la IP llega en `X-Forwarded-For`).
4. Crear la tarea única de crons. Con Vercel parado no hay riesgo de que corran dos veces.
5. Solo si todo pasa: preparar el cambio de DNS y presentarlo para aprobación.

## DNS: lo que hay y cómo volver

Hoy: DNS en Strato (`docks11.rzone.de`, `shades13.rzone.de`); `www.cazurronics.es` → CNAME `cname.vercel-dns.com`. Antes de tocar, captura de todos los registros (también los del correo). Volver atrás es reponer ese CNAME: Vercel conserva proyecto, dominio y variables. La rama no está fusionada: `main` y producción siguen como estaban.

## Ojo

- Vercel guardaba 30 días las fotos de `/api/foto` en su red. En otro host hay que comprobar que su caché respeta `s-maxage`; si no, cada foto vuelve a pedirse a Google (tope `FOTOS_MAX_DIA`).
- El vídeo de la portada pesa: en hosts que cobran el tráfico es lo primero que hay que vigilar.
- El bot de Telegram llama a `https://www.cazurronics.es/api/telegram`; manteniendo el dominio no se toca.

## Prueba en Cloud Run (autorizada por Alejandro el 29-12-2026: aislada, sin dominio y sin facturación nueva)

`despliegue/cloud-run-prueba.sh` despliega, comprueba y borra. Necesita `gcloud` con sesión iniciada; lo más limpio es Cloud Shell, la terminal del navegador de Google Cloud, que no instala nada en ningún ordenador.

Qué puede costar, con precios oficiales de hoy:

| Concepto | Gratis al mes (por cuenta de facturación) | Si se pasa | En esta prueba |
| --- | --- | --- | --- |
| Cloud Run (peticiones) | 180.000 s de vCPU, 360.000 GiB-s, 2 M de peticiones | 0,000024 $/s de vCPU aprox. en nivel 1 | Unos cientos de segundos: 0 € |
| Cloud Build (compilar la imagen) | 2.500 minutos | 0,006 $/min | 3–5 min por despliegue: 0 € |
| Artifact Registry (guardar la imagen) | 0,5 GB | ~0,10 $/GB al mes | Imagen de ~0,2–0,3 GB: 0 € si no se acumulan versiones |
| Cloud Storage (código subido para compilar) | Solo en regiones de EE. UU. | ~0,02 $/GB al mes | Unos 20 MB: menos de 1 céntimo |
| Tráfico de salida | — | ~0,12 $/GB | Megas: menos de 1 céntimo |

Lo gratis se comparte con todo lo que cuelgue de la misma cuenta de facturación. Peor caso con los frenos del script (un solo contenedor, sin acceso público, sin crons): céntimos. Sin esos frenos no hay tope: por eso no se abre al público ni se enciende la tarea de crons hasta aprobarlo aparte.

Esta primera prueba va **sin claves ni datos reales**: valida que la imagen compila y arranca en Google y que las páginas responden. La IA, Redis, Supabase y los crons se prueban en un segundo paso, con las claves metidas por Alejandro en Secret Manager (6 versiones de secreto gratis; después 0,06 $ por versión y mes).
