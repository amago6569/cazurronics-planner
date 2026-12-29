// Mide cuánta CPU gasta organizar la agenda (lo que hacen las páginas de agenda y cada turno del barrido).
// No llama a nada de fuera ni gasta dinero: fabrica una agenda de mentira del tamaño que se le pida.
//   npx vite-node scripts/medir-cpu.mjs            → tamaños por defecto
//   npx vite-node scripts/medir-cpu.mjs -- 60 200  → 60 eventos sueltos al día y 200 de varios días
import { deduplicar, organizarAgenda } from "../src/lib/agenda.js";
import { ZONAS, zonaDe } from "../src/lib/zonas.js";

const DIAS = 21;
const TIPOS = ["Concierto", "Mercadillo", "Exposición", "Teatro", "Feria", "Ruta guiada", "Cata", "Taller infantil", "Fiesta", "Partido"];
const NOMBRES = ["de la Plaza Mayor", "Vidrieras del Mundo", "de San Froilán", "Jazz en el Húmedo", "del Botillo", "de Otoño", "Leonés de Artesanía", "de los Templarios", "Ringorrango", "del Órbigo", "de la Cecina", "Maragato", "de Laciana", "del Cea", "Románico"];
const LUGARES = ["Auditorio Ciudad de León", "Plaza Mayor", "Teatro Bergidum", "Sala Babylon", "Museo de León", "Casa de Cultura", null];
const HORAS = ["10:00", "12:30", "18:00", "20:30", "22:00", "todo el día", ""];

let semilla = 7;
const azar = () => (semilla = (semilla * 16807) % 2147483647) / 2147483647;
const uno = (l) => l[Math.floor(azar() * l.length)];
const pueblos = ZONAS.flatMap((z) => z.pueblos.slice(0, 6));

function evento(i, fecha, largo) {
  return {
    titulo: `${uno(TIPOS)} ${uno(NOMBRES)} ${i}`, categoria: uno(TIPOS).toLowerCase(), localidad: uno(pueblos), lugar: uno(LUGARES), hora: uno(HORAS),
    fecha, fuente: `https://ejemplo.es/${i}`, ...(largo ? { fechaFin: "2099-01-01", permanente: azar() < 0.3 } : {}),
  };
}

function agenda(sueltos, largos) {
  const fijos = Array.from({ length: largos }, (_, i) => evento(`L${i}`, "2026-01-01", true));
  return Array.from({ length: DIAS }, (_, d) => {
    const fecha = `2026-01-${String(d + 1).padStart(2, "0")}`;
    return { fecha, eventos: [...fijos, ...Array.from({ length: sueltos }, (_, i) => evento(`${d}-${i}`, fecha, false))] };
  });
}

function medir(nombre, veces, tarea) {
  tarea(); // calentar
  const antes = process.cpuUsage();
  for (let i = 0; i < veces; i++) tarea();
  const { user, system } = process.cpuUsage(antes);
  const ms = (user + system) / 1000 / veces;
  console.log(`  ${nombre.padEnd(46)} ${ms.toFixed(1).padStart(8)} ms de CPU`);
  return ms;
}

const pedidos = process.argv.slice(2).map(Number).filter((n) => n > 0);
const tamanos = pedidos.length >= 2 ? [[pedidos[0], pedidos[1]]] : [[20, 60], [40, 150], [80, 300]];
for (const [sueltos, largos] of tamanos) {
  const guardada = JSON.stringify(agenda(sueltos, largos));
  // Cada vez se lee de cero, como cuando llega de Redis: así no se mide con ventaja
  const leer = () => JSON.parse(guardada);
  console.log(`\nAgenda de ${DIAS} días: ${sueltos} eventos sueltos al día y ${largos} de varios días`);
  medir("/agenda-leon (toda la provincia)", 3, () => organizarAgenda(leer()));
  medir(`/agenda-leon/[zona] (las ${ZONAS.length} zonas)`, 2, () => {
    const dias = leer();
    for (const z of ZONAS) organizarAgenda(dias.map((d) => ({ fecha: d.fecha, eventos: d.eventos.filter((e) => zonaDe(e) === z.id) })));
  });
  medir("barrido: juntar 30 nuevos en los 21 días", 2, () => {
    for (const d of leer()) deduplicar([...d.eventos, ...Array.from({ length: 30 }, (_, i) => evento(`N${i}`, d.fecha, false))]);
  });
}
