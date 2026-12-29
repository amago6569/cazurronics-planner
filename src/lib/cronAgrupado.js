// ============ CRONS AGRUPADOS ============
// Fuera de Vercel no hay «crons de vercel.json». En vez de dar de alta 60 tareas en otro sitio, UNA sola tarea llama a
// /api/cron cada 5 minutos y aquí se decide qué toca, leyendo el mismo vercel.json (horas en UTC, como en Vercel).
// En Vercel esto no se usa: allí siguen mandando los crons de siempre.
export const MINUTOS_VENTANA = 5;

// "0,30 2 * * 0,3": ¿cumple este valor? Admite *, listas, rangos y pasos
function campo(texto, valor, min, max) {
  return texto.split(",").some((trozo) => {
    const [rango, paso = "1"] = trozo.split("/");
    const [a, b] = rango === "*" ? [min, max] : rango.split("-").map(Number);
    const fin = b ?? (trozo.includes("/") ? max : a);
    return valor >= a && valor <= fin && (valor - a) % Number(paso) === 0;
  });
}

// ¿Toca este horario en este minuto (UTC)?
export function toca(horario, d) {
  const [mi, h, dia, mes, sem] = String(horario).trim().split(/\s+/);
  const semana = campo(sem, d.getUTCDay(), 0, 6) || (d.getUTCDay() === 0 && campo(sem, 7, 0, 7));
  const delMes = campo(dia, d.getUTCDate(), 1, 31);
  // Como en cron: si se dan día del mes y día de la semana, vale cualquiera de los dos
  const diaOk = dia !== "*" && sem !== "*" ? delMes || semana : delMes && semana;
  return campo(mi, d.getUTCMinutes(), 0, 59) && campo(h, d.getUTCHours(), 0, 23) && campo(mes, d.getUTCMonth() + 1, 1, 12) && diaOk;
}

// Las rutas que tocan en el tramo de 5 minutos en el que cae «ahora» (de :00 a :04, de :05 a :09...).
// Así da igual que la llamada llegue unos segundos tarde: cada cron sale una vez y solo una.
export function rutasQueTocan(crons, ahora = new Date()) {
  const tramo = MINUTOS_VENTANA * 60000;
  const inicio = Math.floor(ahora.getTime() / tramo) * tramo;
  const rutas = [];
  for (const c of crons || []) {
    for (let m = 0; m < MINUTOS_VENTANA; m++) {
      if (toca(c.schedule, new Date(inicio + m * 60000))) { rutas.push(c.path); break; }
    }
  }
  return rutas;
}
