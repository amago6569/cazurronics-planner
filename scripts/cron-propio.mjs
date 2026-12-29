// Los crons de vercel.json, fuera de Vercel. Cada minuto mira qué toca y llama a esa ruta con la clave CRON_SECRET,
// igual que hace Vercel (horas en UTC, misma cabecera y mismo «user-agent»). No necesita instalar nada.
//   node scripts/cron-propio.mjs                → se queda encendido y lanza cada cron a su hora
//   node scripts/cron-propio.mjs --lista        → enseña los crons y cuándo toca cada uno (no llama a nada)
//   node scripts/cron-propio.mjs --ya /api/x    → llama ahora a una ruta de la lista (para probar)
// Variables: CRON_URL (por defecto http://127.0.0.1:3000) y CRON_SECRET.
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const archivo = args.find((a) => a.endsWith(".json")) || new URL("../vercel.json", import.meta.url);
const crons = JSON.parse(readFileSync(archivo, "utf8")).crons || [];
const BASE = (process.env.CRON_URL || "http://127.0.0.1:3000").replace(/\/$/, "");

// "0,30 2 * * 0,3" → ¿toca en esta fecha (UTC)? Admite *, listas, rangos y pasos, que es lo que usa vercel.json
function campo(texto, valor, min, max) {
  return texto.split(",").some((trozo) => {
    const [rango, paso = "1"] = trozo.split("/");
    const [a, b] = rango === "*" ? [min, max] : rango.split("-").map(Number);
    const fin = b ?? (trozo.includes("/") ? max : a);
    return valor >= a && valor <= fin && (valor - a) % Number(paso) === 0;
  });
}
export function toca(horario, d) {
  const [mi, h, dia, mes, sem] = horario.trim().split(/\s+/);
  const semana = campo(sem, d.getUTCDay(), 0, 6) || (d.getUTCDay() === 0 && campo(sem, 7, 0, 7));
  const delMes = campo(dia, d.getUTCDate(), 1, 31);
  // Como en cron: si se dan día del mes y día de la semana, vale cualquiera de los dos
  const diaOk = dia !== "*" && sem !== "*" ? delMes || semana : delMes && semana;
  return campo(mi, d.getUTCMinutes(), 0, 59) && campo(h, d.getUTCHours(), 0, 23) && campo(mes, d.getUTCMonth() + 1, 1, 12) && diaOk;
}

async function llamar(ruta) {
  const inicio = Date.now();
  try {
    const res = await fetch(BASE + ruta, {
      headers: { Authorization: `Bearer ${process.env.CRON_SECRET || ""}`, "User-Agent": "vercel-cron/1.0 (servidor propio)" },
      signal: AbortSignal.timeout(5 * 60 * 1000),
    });
    const texto = (await res.text()).replace(/\s+/g, " ").slice(0, 160);
    console.log(`${new Date().toISOString()} ${res.status} ${ruta} ${((Date.now() - inicio) / 1000).toFixed(1)}s ${texto}`);
    return res.status;
  } catch (e) {
    console.error(`${new Date().toISOString()} FALLO ${ruta} ${e?.message || e}`);
    return 0;
  }
}

if (args.includes("--lista")) {
  const ahora = new Date();
  for (const c of crons) {
    let d = new Date(Math.ceil(ahora.getTime() / 60000) * 60000), n = 0;
    while (!toca(c.schedule, d) && n++ < 60 * 24 * 8) d = new Date(d.getTime() + 60000);
    console.log(`${c.schedule.padEnd(16)} ${c.path.padEnd(44)} próxima: ${d.toISOString().slice(0, 16)}Z`);
  }
  console.log(`${crons.length} crons`);
} else if (args.includes("--ya")) {
  const ruta = args[args.indexOf("--ya") + 1];
  if (!crons.some((c) => c.path === ruta)) { console.error("Esa ruta no está en vercel.json"); process.exit(1); }
  process.exit((await llamar(ruta)) === 200 ? 0 : 1);
} else {
  if (!process.env.CRON_SECRET) console.warn("Falta CRON_SECRET: las rutas contestarán 401");
  console.log(`${crons.length} crons contra ${BASE}`);
  let cola = Promise.resolve();
  const tic = () => {
    const d = new Date();
    // De uno en uno: si coinciden dos en el mismo minuto, el segundo espera a que acabe el primero
    for (const c of crons) if (toca(c.schedule, d)) cola = cola.then(() => llamar(c.path));
    const falta = 60000 - (Date.now() % 60000);
    setTimeout(tic, falta + 50);
  };
  setTimeout(tic, 60000 - (Date.now() % 60000) + 50);
}
