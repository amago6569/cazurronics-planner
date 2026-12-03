// ============ MONTAR UN PLAN ============
// Lo que hace /api/plan de verdad, separado para poder compararlo desde el panel (/panel/comparar)
// sin guardar nada ni sumar estadísticas.
//
// Dos modos:
//  · conGoogle = true  (el de siempre): Gemini busca en Google en cada plan. Cada búsqueda se cobra aparte.
//  · conGoogle = false (ahorro): Gemini NO busca. Los eventos salen de la agenda verificada (barrido diario
//    + barrido a medida de esta petición) y los sitios del catálogo de locales comprobados + lo que conoce.
//    Después, como siempre, cada parada se comprueba en Google Places (nombre, nota, teléfono, horario).
// El modo ahorro es el de serie: en la comparación (/panel/comparar) los planes salen igual de bien y así ningún
// plan paga búsquedas. PLANES_CON_GOOGLE=1 en Vercel vuelve al modo con búsqueda.
import { extraerJSON, ErrorIA } from './gemini';
import { llamarIA } from './ia';
import { enSegundoPlano, sinRomper } from './almacen';
import { REGLA_DATOS, textoParaPrompt } from './blindaje';
import { presupuestoAPriceLevel, ajustarAlPresupuesto, obtenerLocalidad, obtenerPrevisionTiempo, enriquecerParada, haversineKm, parsePrecio, TIPOS_CON_FICHA_OBLIGATORIA, TIPOS_EVENTO } from './planUtils';
import { eventosDelDia, eventosParaPrompt, barridoAMedida, unirEventos } from './eventos';
import { preferenciasComunidad, sitiosComprobados, sitiosParaPrompt } from './lugares';
import { deduplicar, esDeVariosDias, fueraDeTemporada, leerHora, mismoEvento, ordenarPorHora } from './agenda';
import { encajaConLoPedido, esDelTipo, filtrarMasEseDia, paradasPedidas, pideAgenda, quitarNoPedidas, tiposIguales } from './intencion';
import { seParecen } from './nombres';
import { AVISO_MAPA, avisoSitio, enProvinciaLeon, sitioFueraEnTexto } from './provincia';
import { dentroDelTopeDiario } from './freno';
import { agendaParaRutas, parajesParaPrompt, rutasParaPrompt } from './rutas';
import { centrarEnPueblo } from './pueblos';
import { avisoSinIA, cocinaPedida, huecosPedidos, montarSinIA } from './planSinIA';

// Lo que hace saltar al plan sin IA: Google sin saldo o sin clave, el tope de gasto del día, todos los modelos caídos o
// una respuesta que no se puede leer. Cualquier otro fallo (un error del código) sigue su camino.
export const esFalloIA = (e) => e instanceof ErrorIA || e instanceof SyntaxError || e?.name === 'TimeoutError';
// La IA tiene hasta el segundo 42: así, si no contesta, al plan sin IA aún le quedan ~15 s para comprobar los sitios
const MS_IA_MAX = 42000;

// ---------- Velocidad: la búsqueda de eventos del momento solo frena el plan cuando hace falta ----------
// Medido el 3-12-2026 (20 casos): los planes que esperaban a barridoAMedida (una búsqueda en Google con IA, 5-22 s)
// tardaban de 11 a 23 s; los demás, 3-5 s. Ahora la búsqueda arranca igual, pero el plan solo la espera entera si la
// persona pide un evento con nombre («un partido de baloncesto», «una charla») y la agenda guardada no lo trae.
// En el resto («algo a cubierto», «qué hay hoy», «una ruta») sale con la agenda guardada tras MS de cortesía y la
// búsqueda sigue por detrás: deja su caché de 6 h y suma lo que encuentre a la agenda del día.
// Red de seguridad: si el plan sale vacío sin ella, se espera y se monta otra vez con lo encontrado.
// PLANES_MS_BUSCAR en Vercel cambia la espera corta (28000 = esperar siempre, como antes).
const msEsperaBusqueda = () => {
  const crudo = String(process.env.PLANES_MS_BUSCAR ?? '').trim();
  const n = Number(crudo);
  return crudo !== '' && Number.isFinite(n) && n >= 0 ? n : 1200;
};
const MS_BUSQUEDA_ENTERA = 28000; // 22 s de búsqueda + 5 s de comprobar las fuentes (lib/eventos.js)
// La promesa, o undefined si no llega en ese plazo
export function conPlazo(promesa, ms) {
  let reloj;
  return Promise.race([promesa, new Promise((r) => { reloj = setTimeout(() => r(undefined), Math.max(0, ms)); })]).finally(() => clearTimeout(reloj));
}
// Cosas que pasan un día y a una hora: si se piden y no están en la agenda, hay que buscarlas antes de montar el plan
const PIDE_EVENTO = /\b(?:charlas?|conferencias?|coloquios?|ponencias?|presentacion(?:es)?|recital(?:es)?|cuentacuentos|talleres|taller|partidos?|futbol|baloncesto|balonmano|carreras?|maraton|trail|torneos?|conciertos?|festival(?:es)?|ferias?|mercadillos?|mercados?|rastro|fiestas?|verbenas?|romerias?|teatro|monologos?|espectaculos?|magia|circo|titeres|cine|peliculas?|exposicion(?:es)?|jornadas?|catas?|procesion(?:es)?|cabalgata|magosto)\b/g;
export function hayQueEsperarBusqueda(apetece, agenda = []) {
  const pedidas = [...new Set(sinTildes(apetece).match(PIDE_EVENTO) || [])];
  if (!pedidas.length) return false;
  const textos = agenda.map((e) => ` ${sinTildes(`${e?.titulo || ''} ${e?.categoria || ''}`)} `);
  // «conciertos» → «concier»: vale singular, plural y derivados
  return !pedidas.every((p) => { const re = new RegExp(`\\b${p.slice(0, Math.max(4, p.length - 2))}`); return textos.some((t) => re.test(t)); });
}

// Solo León capital y provincia. Se mira ANTES de la IA y de Google: un plan de fuera no gasta nada.
export function fueraDeLeon({ lat, lon, texto }) {
  if (!enProvinciaLeon(lat, lon)) return AVISO_MAPA;
  const sitio = sitioFueraEnTexto(texto);
  return sitio ? avisoSitio(sitio) : null;
}

export const planesConGoogle = () => /^(1|si|sí|true)$/i.test(String(process.env.PLANES_CON_GOOGLE || '').trim());

// Si en la zona no sale nada, un segundo intento con toda la provincia (una llamada más a la IA y a Google, solo en ese caso).
// Tope diario para toda la web: 5, unos 0,50 $ al día como mucho (se cambia con PLANES_AMPLIADOS_MAX_DIA en Vercel; ojo, 0 = sin tope).
// Sin 20 s por delante no se intenta.
const MS_MINIMO_AMPLIAR = 20000;
const RADIO_PROVINCIA = 150;

// Pedidos solo de comer o beber ("comer y luego unas cañas", "cenar cocido"): no necesitan buscar eventos en Google.
// La agenda guardada sigue entrando; lo que se ahorra es la búsqueda a medida, la llamada más cara de cada plan.
const COMER_BEBER = /\b(?:comer|comida|cena|cenar|almorzar|almuerzo|desayun\w*|merendar|merienda|tapas?|tapeo|tapear|pinchos?|vinos?|vermu\w*|canas?|cervezas?|copas?|cocido|cecina|botillo|restaurantes?|bar|bares|cafe|cafeteria|brunch|menu|raciones?|asador|mesones?|pizza|hamburguesa|sushi|vegano|vegetariano|chuleton|cordero|lechazo|marisco|pulpo|dulces?|postres?|chocolate)\b/g;
const OTRA_COSA = /\b(?:concierto|musica|fiesta|evento|plan|planes|hacer|ver|visita|museo|exposicion|ruta|teatro|cine|mercad\w*|feria|charla|jornadas?|cata|catas|festival|deporte|partido|ninos|familia|actividad\w*|sorprend\w*|ocio|baile|bailar|discoteca)\b/;
const sinTildes = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
export function soloComerYBeber(apetece) {
  const t = sinTildes(apetece);
  return new RegExp(COMER_BEBER.source).test(t) && !OTRA_COSA.test(t.replace(COMER_BEBER, ' '));
}

// ---------- Lo pedido: ni bares ni restaurantes si no los pidió ----------
// Medido el 3-12-2026: «¿Qué hay hoy?» salió con un restaurante y «Ir a las fiestas de San Froilán» con un bar. El prompt ya
// lo prohíbe, pero la IA a veces lo mete. Se quitan sin IA cuando es seguro: pide la agenda, una ruta o un evento con nombre, no dice
// nada de comer ni de beber, no es un plan abierto y queda al menos otra parada.
const DE_COMER_O_BEBER = new Set(['bar', 'restaurante', 'cafeteria', 'pub', 'taberna']);
const TOMAR_ALGO = /\b(?:donde ver|tomar|beber|picar|potear|aperitivo|terraza|terraceo|salir|noche|merend\w*|hambre|gastro\w*)\b/;
const PLAN_SIN_TEMA = /\b(?:sorprend\w*|pasar el dia|pasar la (?:manana|tarde)|lo que sea|cualquier cosa|un plan|plan completo|de todo)\b/;
export function quitarLocalesNoPedidos(paradas, apetece) {
  if (!Array.isArray(paradas) || paradas.length < 2) return paradas || [];
  const t = sinTildes(apetece);
  // «Una ruta de senderismo» tampoco pide comer (medido el 3-12-2026: 1 de cada 2 veces salía con restaurante)
  const pideEvento = pideAgenda(apetece) || new RegExp(PIDE_EVENTO.source).test(t) || /\b(?:rutas?|senderismo|caminata|excursion)\b/.test(t);
  if (!pideEvento || new RegExp(COMER_BEBER.source).test(t) || TOMAR_ALGO.test(t) || PLAN_SIN_TEMA.test(t)) return paradas;
  if (paradasPedidas(apetece) || localesPedidos(apetece).length) return paradas;
  const resto = paradas.filter((p) => !DE_COMER_O_BEBER.has(sinTildes(p?.tipo)));
  return resto.length ? resto : paradas;
}

// Lo que dura horas aunque la agenda solo dé la de apertura: «Expojoven 10:00» sigue abierta a las 16:00.
// Antes se trataba como un concierto (fuera una hora después de empezar) y desaparecía del plan a media mañana.
const DURA_HORAS = /\b(?:expo|feria|ferias|festival|jornadas?|mercad|muestra|exposicion|exposiciones|congreso|salon|encuentro|certamen|campeonato|torneo|magosto|fiestas?|romeria|verbena|semana|dia de|dia del|mercadillo|rastro|parque infantil|belen|nacimiento|iluminacion|on ice|pista de hielo)/;
const CATEGORIA_LARGA = /^(?:feria|festival|exposicion|mercado|mercadillo|gastronomia|fiesta)$/;
const sinTildesMin = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
export function duraHoras(e) {
  return CATEGORIA_LARGA.test(sinTildesMin(e?.categoria)) || DURA_HORAS.test(sinTildesMin(e?.titulo));
}

// Plan para hoy: fuera lo que empezó hace más de una hora (y no dura varios días) o ya ha terminado.
// Una feria, una exposición o una fiesta sin hora de cierre se da por abierta hasta las 21:00 (o 3 h si empieza tarde).
export function quitarPasados(agenda, fecha, ahora = new Date()) {
  const hoy = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Madrid' }).format(ahora);
  if (fecha !== hoy) return agenda;
  const [h, m] = new Intl.DateTimeFormat('es-ES', { timeZone: 'Europe/Madrid', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(ahora).split(':').map(Number);
  const yaSon = h * 60 + m;
  return agenda.filter((e) => {
    if (e?.permanente || e?.diasSemana?.length || (e?.fechaFin && e.fechaFin > e.fecha)) {
      const { fin } = leerHora(e?.hora);
      return fin == null || fin > yaSon;
    }
    const { min, fin } = leerHora(e?.hora);
    if (fin != null) return fin > yaSon;
    if (min != null && duraHoras(e)) return Math.max(21 * 60, min + 180) > yaSon;
    return min == null || min + 60 > yaSon;
  });
}

// El aviso que ve la persona encima del plan
export function avisoCercano({ apetece, radio, lat, lon, plan }) {
  const pedido = String(apetece || 'lo que buscas').trim().slice(0, 60) || 'lo que buscas';
  if (plan.some((p) => p.parecido)) return `No hemos encontrado «${pedido}». Lo más parecido que hay es esto.`;
  const km = Math.min(...plan.map((p) => haversineKm(lat, lon, Number(p.lat), Number(p.lon))).filter(Number.isFinite));
  if (km > radio) return `En ${radio} km a la redonda no hay nada de «${pedido}». Lo más cercano es esto, a ${Math.round(km)} km.`;
  return `Ese día no hay «${pedido}» tal cual. Lo más cercano es esto.`;
}

// Sin cupo de Google o con la clave mal: el detalle técnico va al registro (planUtils), no a la persona
export const MENSAJE_GOOGLE_NO_RESPONDE = 'Ahora mismo no podemos comprobar los sitios 🦁 Prueba otra vez en un rato.';

export const mensajeSinNadaEnProvincia = (apetece) => `No hemos encontrado «${String(apetece || 'lo que buscas').trim().slice(0, 60) || 'lo que buscas'}» en toda la provincia ese día 🦁 Prueba con otra fecha o pídelo con menos detalle.`;

// ---------- Cuántos sitios y qué hay hoy ----------
const DE_RUTA = new Set(['bar', 'discoteca']);
const PRECIO_TIPICO = { bar: '2-4€', cafeteria: '2-4€', discoteca: '8-12€', restaurante: '15-25€', museo: '3-6€', monumento: 'Gratis' };
// Lo que se le dice a la IA cuando pide un número de sitios. Manda sobre «normalmente 1 parada».
export function bloquePedido(pedido) {
  if (!pedido) return '';
  const { n, tipo, plural } = pedido;
  const comoRuta = DE_RUTA.has(tipo)
    ? `en orden de ruta, a poca distancia andando unos de otros (5-15 min), unos 45-60 min en cada uno y la primera a su hora natural (bares desde las 19:30 si no dice otra hora)${tipo === 'bar' ? '. "precio" de cada bar: una consumición con tapa (2-4€), no una comida' : ''}`
    : 'como opciones para elegir, a la misma hora natural (comer 14:00, cenar 21:00, café 17:00), de zonas o estilos distintos';
  return `- CUÁNTOS (manda sobre todo lo demás): pide ${n} ${plural}. Devuelve EXACTAMENTE ${n} paradas de tipo "${tipo}", cada una un local real DISTINTO con su nombre propio (elige primero entre los SITIOS REALES COMPROBADOS de ese tipo), ${comoRuta}. Si además pide otra cosa (cenar, un concierto...), añade esa parada aparte. Nunca devuelvas menos de ${n} ${plural}.`;
}
export const BLOQUE_AGENDA = `- PIDE LA AGENDA DEL DÍA ("qué hay", "qué hacer", "eventos"): devuelve entre 4 y 6 paradas, todas de la AGENDA VERIFICADA, con su hora real y su "fuente". Primero lo que solo pasa ese día y lo más grande (ferias, festivales, conciertos, teatro, fiestas, partidos), después talleres y exposiciones; visitas a museos o monumentos que se hacen cualquier día, solo si falta. Variedad de tipos y de horas. Sin bares ni restaurantes, salvo que los pida.`;

// «Más cosas ese día»: primero lo que solo pasa ese día (conciertos, ferias, fiestas...) y luego lo que dura semanas
// (exposiciones, visitas). Antes iba por hora y lo de «todo el día» llenaba los 12 huecos: el concierto de la noche no salía.
export function elegirMasEseDia(lista, max = 12) {
  const unicos = lista.filter((e) => !esDeVariosDias(e) && !/^visita/i.test(String(e?.categoria || '')));
  const resto = lista.filter((e) => !unicos.includes(e));
  return ordenarPorHora([...unicos, ...resto].slice(0, max));
}

const enriquecerSeguro = (p, contexto) => enriquecerParada(p, contexto).catch((e) => {
  console.error('[plan] parada', e?.message || e);
  return { parada: null, problemaConfigPlaces: null };
});
const esDeComerOBeber = (tipo) => TIPOS_CON_FICHA_OBLIGATORIA.includes(String(tipo || '').toLowerCase());

// Si dos paradas de comer o beber acaban en el mismo local de Google, la segunda se busca otra vez sin ese local.
// Las búsquedas de Places están en caché (72 h): solo cuesta la ficha del local nuevo.
export async function separarRepetidos(enriquecidas, originales, contexto, enriquecer = enriquecerSeguro) {
  const usados = new Set();
  for (let i = 0; i < enriquecidas.length; i++) {
    const id = enriquecidas[i]?.parada?.placeId;
    if (!id) continue;
    if (!usados.has(id)) { usados.add(id); continue; }
    if (!esDeComerOBeber(originales[i]?.tipo) || Date.now() > contexto.limite - 4000) continue; // lo quita deduplicar
    const otra = await enriquecer(originales[i], { ...contexto, excluir: new Set(usados) });
    enriquecidas[i] = otra?.parada?.placeId && !usados.has(otra.parada.placeId) ? otra : { parada: null, problemaConfigPlaces: otra?.problemaConfigPlaces || null };
    if (enriquecidas[i].parada?.placeId) usados.add(enriquecidas[i].parada.placeId);
  }
}

const hhmm = (m) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const HORA_NATURAL = { bar: 20 * 60, discoteca: 23 * 60 + 30, restaurante: 14 * 60, cafeteria: 17 * 60, museo: 11 * 60, monumento: 11 * 60 };
const BUSQUEDAS_DE_RESERVA = {
  bar: ['Bar de tapas', 'Bar de vinos', 'Cervecería', 'Taberna', 'Bar', 'Pub'],
  restaurante: ['Restaurante', 'Mesón', 'Asador', 'Restaurante de cocina leonesa'],
  cafeteria: ['Cafetería', 'Café', 'Pastelería cafetería'],
  discoteca: ['Discoteca', 'Pub de copas'],
  museo: ['Museo'],
  monumento: ['Monumento'],
};
function andando(a, b) {
  const km = haversineKm(Number(a.lat), Number(a.lon), Number(b.lat), Number(b.lon));
  if (!Number.isFinite(km)) return '';
  return km <= 2.5 ? `${Math.max(2, Math.round((km / 4.5) * 60))} min andando desde la parada anterior` : `${Math.round(km)} km en coche desde la parada anterior`;
}

// Completa el plan hasta los N sitios pedidos: primero locales ya comprobados del catálogo (cerca del último), luego
// búsquedas de reserva en Google Maps de la zona («Bar de tapas en Boñar»). Cada uno pasa por la misma comprobación
// (ficha real, abierto ese día, en la provincia) y nunca repite un local. Solo se gasta Places si la IA se quedó corta.
export async function completarPedido(ruta, pedido, { sitios, contexto, fecha, ahora = new Date() }, enriquecer = enriquecerSeguro) {
  const delTipo = () => ruta.filter((p) => esDelTipo(p, pedido.tipo));
  let faltan = pedido.n - delTipo().length;
  if (faltan <= 0) return 0;
  const usados = new Set(ruta.map((p) => p.placeId).filter(Boolean));
  const ultimo = delTipo().at(-1);
  const [la, lo] = ultimo ? [Number(ultimo.lat), Number(ultimo.lon)] : [Number(contexto.lat), Number(contexto.lon)];
  const tipos = tiposIguales(pedido.tipo);
  const delCatalogo = (sitios || [])
    .filter((s) => tipos.includes(String(s.t || '').toLowerCase()) && !ruta.some((p) => seParecen(p.titulo, s.n) || seParecen(p.nombreGoogle || '', s.n)))
    .sort((a, b) => haversineKm(la, lo, a.la, a.lo) - haversineKm(la, lo, b.la, b.lo))
    .map((s) => ({ titulo: s.n, tipo: pedido.tipo, precio: s.p || PRECIO_TIPICO[pedido.tipo] || null, lat: s.la, lon: s.lo, descripcion: '' }));
  const zona = contexto.nombreZona || 'León';
  const enMaps = (q) => ({ titulo: `${q} en ${zona}`, tipo: pedido.tipo, precio: PRECIO_TIPICO[pedido.tipo] || null, descripcion: '' });
  const reserva = (BUSQUEDAS_DE_RESERVA[pedido.tipo] || ['Bar']).map(enMaps);
  // «Cenar algo leonés»: primero la búsqueda por esa cocina; el catálogo no sabe qué cocina tiene cada sitio
  const candidatos = [...(pedido.cocina ? [enMaps(pedido.cocina)] : []), ...delCatalogo.slice(0, 8), ...reserva];

  // Las horas libres. En ruta: detrás del último bar mientras sea antes de las 22:30; si no, antes del primero (un martes
  // en un pueblo los bares cierran pronto: «3 bares en Boñar» con el primero a las 21:30 se quedaba en 1) y, si no queda
  // otra, más tarde. Opciones (restaurantes, cafés): todas a la misma hora. Si es para hoy, nunca antes de ahora.
  const hoy = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Madrid' }).format(ahora);
  const [h, m] = new Intl.DateTimeFormat('es-ES', { timeZone: 'Europe/Madrid', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(ahora).split(':').map(Number);
  const yaSon = fecha === hoy ? Math.ceil((h * 60 + m + 30) / 15) * 15 : 0;
  const enRuta = DE_RUTA.has(pedido.tipo);
  const minutos = delTipo().map((p) => leerHora(p.hora).min).filter((x) => x != null);
  const natural = Math.max(pedido.hora ?? HORA_NATURAL[pedido.tipo] ?? 20 * 60, yaSon);
  const pasos = Array.from({ length: faltan + 2 }, (_, k) => (k + 1) * 50);
  let huecos;
  if (!enRuta) huecos = [minutos[0] ?? natural];
  else if (!minutos.length) huecos = [natural, ...pasos.map((d) => natural + d)].filter((x) => x < 24 * 60);
  else {
    const [primero, ultimoMin] = [Math.min(...minutos), Math.max(...minutos)];
    const despues = pasos.map((d) => ultimoMin + d);
    huecos = [
      ...despues.filter((x) => x <= 22 * 60 + 30),
      ...pasos.map((d) => primero - d).filter((x) => x >= Math.max(yaSon, 18 * 60)),
      ...despues.filter((x) => x > 22 * 60 + 30 && x < 24 * 60),
    ];
  }
  if (!huecos.length) huecos = [Math.min(natural, 24 * 60 - 1)];

  const añadidos = new Set();
  let añadidas = 0, i = 0;
  while (faltan > 0 && i < candidatos.length && huecos.length && Date.now() < contexto.limite - 4000) {
    const tanda = candidatos.slice(i, i + faltan);
    i += tanda.length;
    // Cada uno de la tanda prueba una hora libre distinta. Si dos caen en el mismo local, el segundo no entra y se tira del
    // siguiente candidato; si el local estaba cerrado a esa hora, esa hora pasa al final de la cola
    const horas = tanda.map((_, j) => huecos[j % huecos.length]);
    const hechas = await Promise.all(tanda.map((p, j) => enriquecer({ ...p, hora: hhmm(horas[j]) }, { ...contexto, excluir: new Set(usados) })));
    hechas.forEach((r, j) => {
      const p = r?.parada, hueco = horas[j];
      const k = huecos.indexOf(hueco);
      if (!p) { if (r?.cerrado && enRuta && k >= 0) huecos.push(...huecos.splice(k, 1)); return; }
      if (faltan <= 0 || !enProvinciaLeon(p.lat, p.lon)) return;
      if (p.placeId && usados.has(p.placeId)) return;
      if (ruta.some((x) => seParecen(x.titulo, p.titulo))) return;
      if (p.placeId) usados.add(p.placeId);
      p.hora = hhmm(hueco);
      ruta.push(p);
      añadidos.add(p);
      añadidas++;
      faltan--;
      if (enRuta && k >= 0) huecos.splice(k, 1);
    });
  }
  // Cómo se llega a cada bar añadido: desde el anterior por hora
  if (enRuta) {
    const orden = delTipo().sort((a, b) => (leerHora(a.hora).min ?? 0) - (leerHora(b.hora).min ?? 0));
    orden.forEach((p, k) => { if (k > 0 && añadidos.has(p)) p.transporte = andando(orden[k - 1], p); });
  }
  return añadidas;
}

// La IA escribe lat y lon a ojo. Si la parada es un evento de la agenda que trae su posición de los datos abiertos de la
// Junta, se usa esa; si no, ninguna (enriquecerParada la busca en Google por su local o la deja sin chincheta).
// coordsFiables solo lo pone el servidor: si la IA lo escribe, se borra.
export function conCoordenadasDeAgenda(p, agenda = []) {
  const { coordsFiables, ...q } = p || {};
  const e = q.fuente ? (agenda || []).find((x) => x?.fuente === q.fuente && x.origen === 'jcyl' && x.lat != null && x.lon != null) : null;
  return e ? { ...q, lat: e.lat, lon: e.lon, coordsFiables: true } : q;
}

// ---------- Lo que pide y tiene que estar ----------
// 24-11-2026, Alejandro: «cenar algo leonés y luego salir de fiesta» dio solo «el sitio de fiesta, a las 20:30, que seguro
// que esa discoteca ni está abierta». Una parada de tipo «fiesta» o «evento» no pide ficha de Google ni se mira si abre,
// y si la cena no pasa la comprobación (cerrado ese día, nombre que Google no conoce) desaparecía sin más.
// Ahora, leído sin IA (los mismos huecos que el plan sin IA): cada local que nombra («cenar» = restaurante, «salir de
// fiesta» o «copas» = discoteca o pub, «merendar» = cafetería, «tapas» = bar) tiene que estar en el plan, comprobado y
// abierto a su hora. Si no está, se busca uno (catálogo y Google Maps) y, si no hay ninguno abierto, se dice.
const TIPOS_LOCAL = new Set(['restaurante', 'discoteca', 'cafeteria', 'bar']);
const DE_FIESTA = ['discoteca', 'pub'];
const NOMBRE_LOCAL = { restaurante: 'restaurante', discoteca: 'sitio de fiesta', cafeteria: 'cafetería', bar: 'bar' };
export function localesPedidos(apetece) {
  return huecosPedidos(apetece).filter((h) => h.tipo && TIPOS_LOCAL.has(h.tipo) && !h.agenda);
}
// «a las 22», «22:30», «22 h»: la persona ha dicho la hora y manda la suya
const DICE_HORA = /\b(?:a las \d{1,2}|\d{1,2}[:.]\d{2}|\d{1,2}\s?h(?:oras)?\b)/;

// Antes de comprobar en Google: si pide salir de fiesta, la parada de fiesta que la IA no ha sacado de la agenda es un
// local (discoteca o pub, con ficha y horario) y va de noche: desde las 23:00 y después de cenar, salvo que diga la hora.
// 25-11-2026, ya publicado #97: para el sábado puso «23:00 Magical Fest On Ice» (patinaje sobre hielo, «Todo el día» en la
// agenda) como la fiesta. Un evento de la agenda que la IA pone de noche sin que su hora en la agenda sea de noche no es
// salir de fiesta (y a esa hora puede estar cerrado): se quita y completarLocalesPedidos busca un local abierto.
const DE_NOCHE = 21 * 60 + 30;
function eventoDeDiaPuestoDeNoche(p, agenda) {
  const min = leerHora(p?.hora).min;
  if (min == null || (min < DE_NOCHE && min >= 6 * 60)) return false;
  const e = p?.fuente ? (agenda || []).find((x) => x?.fuente === p.fuente) : null;
  if (!e) return false;
  const h = leerHora(e.hora);
  const deNoche = (h.min != null && (h.min >= 21 * 60 || h.min < 6 * 60)) || (h.fin != null && (h.fin >= 23 * 60 || h.fin < 6 * 60));
  return !deNoche;
}

export function ajustarFiesta(paradas, apetece, fuentesAgenda = null, agenda = []) {
  if (!localesPedidos(apetece).some((h) => h.tipo === 'discoteca')) return paradas;
  const horaDada = DICE_HORA.test(sinTildes(apetece));
  const cena = paradas.find((p) => String(p?.tipo || '').toLowerCase() === 'restaurante' && (leerHora(p.hora).min ?? 0) >= 19 * 60);
  const finCena = cena ? (leerHora(cena.hora).min ?? 21 * 60) + 90 : 0;
  const desde = Math.max(23 * 60, finCena);
  return paradas.filter((p) => !(TIPOS_EVENTO.includes(String(p?.tipo || '').toLowerCase()) && eventoDeDiaPuestoDeNoche(p, agenda))).map((p) => {
    const tipo = String(p?.tipo || '').toLowerCase();
    const deAgenda = Boolean(p?.fuente) && (fuentesAgenda ? fuentesAgenda.has(String(p.fuente)) : false);
    const q = { ...p };
    if (['fiesta', 'evento', 'festival'].includes(tipo) && !deAgenda) q.tipo = 'discoteca';
    if (DE_FIESTA.includes(String(q.tipo || '').toLowerCase()) && !horaDada) {
      const min = leerHora(q.hora).min;
      // De madrugada (00:30) ya está bien; antes de las 23:00 o antes de acabar de cenar, no
      if (min == null || (min >= 6 * 60 && min < desde)) q.hora = hhmm(Math.min(desde, 24 * 60 - 1));
    }
    return q;
  });
}

// ¿Ya hay en el plan un sitio para ese hueco? Para la fiesta vale una discoteca o un pub, o un bar, una fiesta o un
// concierto de la agenda desde las 22:00
function cubreHueco(ruta, hueco) {
  if (hueco.tipo !== 'discoteca') return ruta.some((p) => esDelTipo(p, hueco.tipo));
  return ruta.some((p) => {
    const tipo = String(p?.tipo || '').toLowerCase();
    if (DE_FIESTA.includes(tipo)) return true;
    return ['bar', 'fiesta', 'festival', 'concierto'].includes(tipo) && (leerHora(p.hora).min ?? 0) >= 22 * 60;
  });
}

// Completa los locales pedidos que faltan. Devuelve los textos de lo que no se ha encontrado (para el aviso)
export async function completarLocalesPedidos(ruta, apetece, pedido, datos, completar = completarPedido) {
  const faltan = [];
  const huecos = localesPedidos(apetece);
  for (const hueco of huecos) {
    if (pedido && tiposIguales(pedido.tipo).includes(hueco.tipo)) continue; // «4 bares»: ya lo completa el pedido
    if (cubreHueco(ruta, hueco)) continue;
    const hora = hueco.tipo === 'discoteca' ? Math.max(hueco.hora ?? 23 * 60 + 30, ...ruta.filter((p) => esDelTipo(p, 'restaurante')).map((p) => (leerHora(p.hora).min ?? 0) + 90)) : hueco.hora;
    // 25-11-2026: para «cenar» la IA puso un bar a las 21:00 («Ezequiel Calle Ancha»). El restaurante lo sustituye, para no
    // dejar dos sitios a la misma hora; si no hay restaurante abierto, ese bar se queda como cena. Si pidió bares, no se toca
    const enLugarDe = hueco.tipo === 'restaurante' && hora != null && !huecos.some((h) => h.tipo === 'bar')
      ? ruta.find((p) => esDelTipo(p, 'bar') && Math.abs((leerHora(p.hora).min ?? -999) - hora) <= 60)
      : null;
    const añadidas = await completar(ruta, { n: 1, tipo: hueco.tipo, plural: NOMBRE_LOCAL[hueco.tipo], hora, cocina: hueco.tipo === 'restaurante' ? cocinaPedida(apetece) : null }, datos);
    if (añadidas && enLugarDe) ruta.splice(ruta.indexOf(enLugarDe), 1);
    if (!añadidas && !enLugarDe) faltan.push(`${NOMBRE_LOCAL[hueco.tipo]} abierto a las ${hhmm(Math.min(hora ?? 20 * 60, 24 * 60 - 1))}`);
  }
  return faltan;
}

// El MUSAC y la exposición del MUSAC son el mismo sitio dos veces (R3; medido el 3-12-2026). Si un evento de la agenda y un
// sitio comparten ficha de Google, se queda el evento, que es lo concreto de ese día. Dos eventos en el mismo recinto se quedan.
export function quitarSitioDeSuEvento(ruta) {
  const conEvento = new Set(ruta.filter((p) => p.placeId && p.fuente).map((p) => p.placeId));
  const sobran = ruta.filter((p) => p.placeId && !p.fuente && conEvento.has(p.placeId));
  if (sobran.length && sobran.length < ruta.length) ruta.splice(0, ruta.length, ...ruta.filter((p) => !sobran.includes(p)));
  return ruta;
}

// ---------- Cercanía: como mucho 15 min andando entre paradas seguidas (R9 de PLANES.md) ----------
// Medido el 3-12-2026: 3 de 20 planes tenían un tramo de 1,4-1,6 km («Parque navideño» y luego comer a 1,4 km).
// La IA no mide distancias, así que se arregla después, con la ruta ya ordenada por hora:
//  1) Un bar, restaurante o cafetería lejos de la parada fija de al lado (un evento, un museo) se cambia por otro
//     ya comprobado del catálogo, del mismo tipo, a menos de 15 min y abierto a esa hora. No si pidió una cocina
//     concreta («cocido»): el catálogo no sabe qué se come en cada sitio.
//  2) Si aun así queda un tramo largo y hay 3 paradas o más, sale la que lo provoca (primero la que menos tiene que
//     ver con lo pedido). Nunca algo pedido con nombre («cenar y salir de fiesta») ni si pidió un número de sitios.
// Con más de 12 km de radio es un plan de coche por la provincia y no se toca.
export const KM_ANDANDO = 1.2;
const RADIO_MAX_ANDANDO = 12;
const LOCAL_CAMBIABLE = new Set(['bar', 'restaurante', 'cafeteria']);
const tipoDe = (p) => sinTildes(p?.tipo);
const kmEntre = (a, b) => haversineKm(Number(a.lat), Number(a.lon), Number(b.lat), Number(b.lon));
const tramoLargo = (ruta) => ruta.findIndex((p, i) => i > 0 && !(kmEntre(ruta[i - 1], p) <= KM_ANDANDO));
export async function acercarParadas(ruta, apetece, { contexto, pedido = null, presupuestoMax = Infinity }, { buscar = sitiosComprobados, enriquecer = enriquecerSeguro } = {}) {
  if (ruta.length < 2 || !(Number(contexto.radio) <= RADIO_MAX_ANDANDO) || tramoLargo(ruta) < 0) return ruta;
  const tocadas = new Set();
  if (!cocinaPedida(apetece)) {
    for (let i = 0; i < ruta.length && Date.now() < contexto.limite - 6000; i++) {
      const p = ruta[i];
      if (!LOCAL_CAMBIABLE.has(tipoDe(p))) continue;
      const vecinas = [ruta[i - 1], ruta[i + 1]].filter(Boolean);
      if (vecinas.every((v) => kmEntre(p, v) <= KM_ANDANDO)) continue;
      const fijas = vecinas.filter((v) => !LOCAL_CAMBIABLE.has(tipoDe(v)));
      if (!fijas.length) continue; // dos locales lejos entre sí: no se sabe cuál de los dos mover
      const tipos = tiposIguales(tipoDe(p));
      const usados = new Set(ruta.map((x) => x.placeId).filter(Boolean));
      const resto = ruta.reduce((suma, x) => suma + (x === p ? 0 : parsePrecio(x.precio)), 0);
      const cerca = ((await sinRomper(buscar(Number(fijas[0].lat), Number(fijas[0].lon), 1, 60, tipos), 'sitios cerca')) || [])
        .filter((s) => tipos.includes(String(s.t || '').toLowerCase())
          && fijas.every((v) => haversineKm(Number(v.lat), Number(v.lon), s.la, s.lo) <= KM_ANDANDO * 0.9)
          && !ruta.some((x) => seParecen(x.titulo, s.n) || seParecen(x.nombreGoogle || '', s.n)))
        .slice(0, 3);
      for (const s of cerca) {
        const hecha = await enriquecer({ titulo: s.n, tipo: p.tipo, precio: s.p || p.precio, lat: s.la, lon: s.lo, descripcion: '', hora: p.hora }, { ...contexto, excluir: new Set(usados) });
        const nueva = hecha?.parada;
        if (!nueva || !enProvinciaLeon(nueva.lat, nueva.lon) || (nueva.placeId && usados.has(nueva.placeId))) continue;
        if (!fijas.every((v) => kmEntre(nueva, v) <= KM_ANDANDO)) continue;
        if (parsePrecio(nueva.precio) > parsePrecio(p.precio) && resto + parsePrecio(nueva.precio) > Number(presupuestoMax) + 0.001) continue;
        nueva.hora = p.hora;
        ruta[i] = nueva;
        tocadas.add(nueva);
        if (ruta[i + 1]) tocadas.add(ruta[i + 1]);
        break;
      }
    }
  }
  if (tramoLargo(ruta) >= 0 && ruta.length >= 3 && !pedido) {
    const huecos = localesPedidos(apetece);
    const encaja = (x) => encajaConLoPedido({ titulo: x.titulo, categoria: x.tipo }, apetece);
    const quitables = ruta
      .map((x, i) => ({ x, i }))
      .filter(({ x, i }) => !huecos.some((h) => esDelTipo(x, h.tipo)) && tramoLargo(ruta.filter((_, j) => j !== i)) < 0)
      .sort((a, b) => Number(encaja(a.x)) - Number(encaja(b.x)) || b.i - a.i);
    if (quitables.length) {
      const { i } = quitables[0];
      ruta.splice(i, 1);
      if (ruta[i]) tocadas.add(ruta[i]);
    } else {
      // Quitar una no basta (Catedral a las 10:00 y dos cosas en el MUSAC por la tarde): se queda el tramo más largo que
      // se anda entero, si tiene 2 paradas o más y no deja fuera nada pedido con nombre
      const tramos = [];
      for (let i = 0, desde = 0; i <= ruta.length; i++) {
        if (i === ruta.length || (i > 0 && !(kmEntre(ruta[i - 1], ruta[i]) <= KM_ANDANDO))) { tramos.push([desde, i]); desde = i; }
      }
      const [desde, hasta] = tramos.sort((a, b) => (b[1] - b[0]) - (a[1] - a[0]) || a[0] - b[0])[0];
      const fuera = ruta.filter((_, i) => i < desde || i >= hasta);
      if (hasta - desde >= 2 && !fuera.some((x) => huecos.some((h) => esDelTipo(x, h.tipo)))) ruta.splice(0, ruta.length, ...ruta.slice(desde, hasta));
    }
  }
  ruta.forEach((x, k) => { if (k > 0 && tocadas.has(x)) x.transporte = andando(ruta[k - 1], x); });
  return ruta;
}

// Devuelve { exito: true, plan, prevision, masEseDia, nombreZona, uso, aviso? } o { exito: false, mensaje, vacio? }
export async function montarPlan(peticionOriginal, opciones = {}) {
  const { inicio = Date.now(), msIA = 55000 } = opciones;
  // «Cuevas en Sahelices de Sabero» con el mapa en León (el punto de serie): el plan va a Sahelices, no a León
  const { peticion, pueblo } = centrarEnPueblo(peticionOriginal);
  const centro = pueblo ? { centro: [peticion.lat, peticion.lon], radio: peticion.radio } : {};
  const avisoPueblo = pueblo ? `Plan en ${pueblo.nombre}, como has escrito (el punto del mapa estaba en otro sitio).` : null;
  const resultado = await montarEnZona(peticion, opciones, inicio, msIA);
  if (!pueblo || !resultado.exito) return resultado;
  return { ...resultado, ...centro, aviso: resultado.aviso || avisoPueblo };
}

async function montarEnZona(peticion, opciones, inicio, msIA) {
  const busqueda = {}; // la búsqueda de eventos del momento: la lanza el primer intento y la comparten los siguientes
  let primero = await intentoPlan(peticion, { ...opciones, inicio, busqueda });
  // Vacío sin haber esperado a la búsqueda: ahora sí se espera y, si trae algo, se monta otra vez (una llamada más a la IA)
  if (!primero.exito && primero.vacio && busqueda.promesa && !busqueda.llego && inicio + msIA - Date.now() >= MS_MINIMO_AMPLIAR + 8000) {
    const hallados = await conPlazo(busqueda.promesa, Math.min(MS_BUSQUEDA_ENTERA, inicio + msIA - Date.now() - MS_MINIMO_AMPLIAR));
    if (hallados?.length) primero = await intentoPlan(peticion, { ...opciones, inicio, busqueda });
  }
  if (primero.exito || !primero.vacio || inicio + msIA - Date.now() < MS_MINIMO_AMPLIAR) return primero;
  if (!(await dentroDelTopeDiario('plan-ampliado', Number(process.env.PLANES_AMPLIADOS_MAX_DIA ?? 5)))) return primero;
  const amplio = await intentoPlan({ ...peticion, radio: Math.max(Number(peticion.radio) || 0, RADIO_PROVINCIA) }, { ...opciones, inicio, ampliado: true }).catch((e) => {
    console.error('[plan] intento ampliado', e?.message || e);
    return null;
  });
  // Ya se ha buscado en toda la provincia: "amplía el radio" no serviría de nada
  if (amplio?.vacio) return { ...primero, mensaje: mensajeSinNadaEnProvincia(peticion.apetece) };
  if (!amplio?.exito) return primero;
  return { ...amplio, ampliado: true, aviso: avisoCercano({ ...peticion, plan: amplio.plan }) };
}

async function intentoPlan(peticion, { conGoogle = planesConGoogle(), inicio = Date.now(), msIA = 55000, msTotal = 58000, ampliado = false, sinIA = false, busqueda = {} } = {}) {
  const { fecha, apetece, presupuestoMin, presupuestoMax, radio, lat, lon } = peticion;
  // «4 bares» = 4 bares; «qué hay hoy» = la agenda del día. Se lee sin IA (lib/intencion.js)
  const pedido = paradasPedidas(apetece);
  const agendaPedida = pideAgenda(apetece);
  const fuera = fueraDeLeon({ lat, lon, texto: apetece });
  if (fuera) return { exito: false, mensaje: fuera };
  const MAPS_KEY = process.env.GOOGLE_MAPS_API_KEY || process.env.GEMINI_API_KEY;
  const priceLevelObjetivo = presupuestoAPriceLevel(presupuestoMin, presupuestoMax);

  const nombreZona = await obtenerLocalidad(lat, lon, MAPS_KEY) || 'un punto de la provincia de León';
  // En paralelo con el tiempo: 1) la agenda guardada de ese día, 2) un barrido a medida de ESTA petición
  // (eventos, mercadillos, ferias, exposiciones, pueblos cercanos...), 3) lo que la comunidad ha valorado en la zona
  // y 4) en modo ahorro, los locales reales ya comprobados del radio. Si algo falla, el plan sale igual.
  if (!busqueda.promesa && !(sinIA || ampliado || soloComerYBeber(apetece))) {
    busqueda.promesa = enSegundoPlano(() => barridoAMedida({ fecha, apetece, zona: nombreZona, radio, lat, lon }), 'barrido a medida');
  }
  const agendaGuardada = sinRomper(eventosDelDia(fecha, { lat, lon, radio }), 'eventos');
  // Cuánto se espera a la búsqueda: entera si pide un evento que la agenda guardada no trae; si no, lo justo
  const esperaBusqueda = async () => {
    const guardados = quitarPasados(((await agendaGuardada) || []).filter((e) => !fueraDeTemporada(e, fecha)), fecha);
    return conPlazo(busqueda.promesa, hayQueEsperarBusqueda(apetece, guardados) ? MS_BUSQUEDA_ENTERA : msEsperaBusqueda());
  };
  const [tiempo, eventosDia, eventosAMedida, prefs, sitios] = await Promise.all([
    obtenerPrevisionTiempo(lat, lon, fecha),
    agendaGuardada,
    busqueda.promesa && !sinIA ? esperaBusqueda() : null,
    sinRomper(preferenciasComunidad(lat, lon, radio), 'preferencias'),
    conGoogle && !pedido && !sinIA ? null : sinRomper(sitiosComprobados(lat, lon, radio, sinIA ? 120 : 40, pedido ? tiposIguales(pedido.tipo) : null), 'sitios comprobados'),
  ]);
  if (busqueda.promesa && eventosAMedida !== undefined) busqueda.llego = true;
  const busquedaPendiente = Boolean(busqueda.promesa) && !busqueda.llego && !sinIA;
  const previsionTiempo = tiempo?.texto || null; // lo que ve la persona; lo de "día malo" es solo para la IA

  // Nada de "Actividades Verano" en noviembre: ni para la IA ni en Más cosas ese día
  // Y si el plan es para hoy, nada que ya haya empezado hace rato o terminado
  const agendaDelDia = quitarPasados(unirEventos(eventosAMedida || [], eventosDia || []).filter((e) => !fueraDeTemporada(e, fecha)), fecha);
  const bloqueAgenda = eventosParaPrompt(agendaParaRutas(agendaDelDia, apetece), agendaPedida ? 40 : 30, apetece);
  const bloqueComunidad = [
    prefs?.favoritos?.length ? `FAVORITOS DE LA COMUNIDAD CAZURRONICS en esta zona (gente que fue y le encantó; priorízalos si encajan): ${prefs.favoritos.join(', ')}.` : '',
    prefs?.evitar?.length ? `EVITA estos sitios (malas experiencias reales de usuarios): ${prefs.evitar.join(', ')}.` : '',
  ].filter(Boolean).join('\n');

  // Manda lo que pide la persona: el tiempo decide cuánto se avisa, no qué se propone. Solo en un plan abierto elige el tiempo.
  const bloqueTiempo = previsionTiempo
    ? `PREVISIÓN DEL TIEMPO REAL: ${previsionTiempo}. Si pide algo concreto, también de exterior (naturaleza, una ruta, una terraza), dáselo aunque haga mal tiempo: el tiempo no cambia el tema. Si pide un plan abierto sin tema, elige según el tiempo. Al final de la descripción añade SIEMPRE una nota secundaria: "(Alternativa por si cambia el tiempo: [sitio real])".${tiempo.dia === 'malo' ? ' ESE DÍA HACE MALO: en las paradas de exterior empieza la descripción avisando del tiempo con una frase y que la alternativa sea un sitio real a cubierto.' : ''}` : '';

  const instruccionBusqueda = conGoogle
    ? `1. Busca en Google Search eventos efímeros para ${fecha} (y también mercadillos, ferias, exposiciones y fiestas que estén en marcha ese día) y sitios bien valorados.`
    : `1. Los eventos (conciertos, mercadillos, ferias, exposiciones, fiestas...) salen SOLO de la AGENDA VERIFICADA de arriba: no añadas eventos que no estén en ella. Los sitios (bares, restaurantes, cafeterías, museos, monumentos, parques...) elígelos entre los SITIOS REALES COMPROBADOS cuando encajen, o entre sitios reales y bien valorados que conozcas con seguridad en esa zona. Antes de decidir, compara varias opciones de cada tipo y quédate con la mejor combinación de calidad, precio, distancia y lo que pide el usuario.`;

  // Si el plan es para hoy, la IA tiene que saber qué hora es: un plan con paradas ya pasadas no sirve
  const ahora = new Date();
  const hoyEnLeon = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Madrid' }).format(ahora);
  const horaEnLeon = new Intl.DateTimeFormat('es-ES', { timeZone: 'Europe/Madrid', hour: '2-digit', minute: '2-digit' }).format(ahora);
  const bloqueHoy = fecha === hoyEnLeon ? `EL PLAN ES PARA HOY Y SON LAS ${horaEnLeon}: todas las paradas empiezan después de esta hora.` : '';

  // Con 0 € la IA a veces proponía solo cosas de pago y el plan salía vacío («Presupuesto muy bajo»): 2 de 3 veces el 3-12-2026
  const bloqueGratis = Number(presupuestoMax) <= 0
    ? 'PRESUPUESTO 0 €: no puede gastar nada. TODAS las paradas tienen que ser gratis de verdad (paseos, parques, miradores, monumentos por fuera, mercadillos, exposiciones y eventos de entrada libre de la agenda) y llevar "precio": "Gratis". Nada de bares, restaurantes ni museos o espectáculos de pago.'
    : '';

  const prompt = `
      Eres Cazurronics Planner. Crea un plan en León (solo León capital y provincia, España).
      DATOS: Zona: ${nombreZona} (Lat ${lat}, Lon ${lon}). Radio: ${radio}km. Presupuesto TOTAL: ${presupuestoMin}€ - ${presupuestoMax}€. Apetece: ${textoParaPrompt(apetece)}. Fecha: ${fecha}.
      ${REGLA_DATOS}
      ${bloqueGratis}
      ${bloqueHoy}
      ${bloqueTiempo}
      ${bloqueAgenda}
      ${conGoogle && !pedido ? '' : sitiosParaPrompt(sitios)}
      ${rutasParaPrompt(apetece, lat, lon, radio)}
      ${soloComerYBeber(apetece) ? '' : parajesParaPrompt(lat, lon, radio)}
      ${bloqueComunidad}
      ALCANCE (lo más importante): dale a la persona EXACTAMENTE lo que pide, ni más ni menos.
      ${bloquePedido(pedido)}
      ${agendaPedida ? BLOQUE_AGENDA : ''}
      - Si pide algo CONCRETO sin decir cuántos (por ejemplo "una charla", "un concierto", "dónde ver el partido", "un sitio para comer cocido"), devuelve SOLO eso: normalmente 1 parada, y como mucho 2 o 3 si son opciones del mismo tipo a distintas horas. NO añadas comidas, copas, paseos ni visitas que no ha pedido.
      - Si pide varias cosas (por ejemplo "comer y luego salir de fiesta"), una parada por cada cosa pedida, en ese orden.
      - Solo si pide un plan abierto SIN tema concreto ("un plan", "qué hacer", "sorpréndeme", "pasar el día") monta un plan completo de varias paradas. Si menciona un tema concreto, manda el tema aunque diga "plan" (por ejemplo "un plan con charla" = solo la charla).
      - Cada parada a su hora natural: comer entre 13:30 y 15:30, cenar entre 20:30 y 22:30, copas y fiesta desde las 23:00, salvo que pida otra hora. "Comer" o "cenar" es un sitio donde se come (restaurante, mesón o bar de comidas): un evento de la agenda no lo sustituye. Deja tiempo real entre paradas (lo que dura cada una más el camino) y un orden que no obligue a ir y volver.${Number(radio) <= RADIO_MAX_ANDANDO ? ' Entre una parada y la siguiente, 15 minutos andando como mucho (1,2 km en línea recta, mira las coordenadas): si un sitio queda más lejos, elige otro del mismo tipo más cerca o déjalo fuera.' : ''} En "transporte" pon cómo se llega desde la parada anterior.
      - LOS PUEBLOS: si la zona es un pueblo o pide algo de un pueblo, propón lo de ese pueblo y su entorno (cuevas, cascadas, miradores, lagos, hoces, museos, castros, ermitas, rutas) con su nombre oficial, antes que irte a la capital o a otro sitio más famoso. Una cueva, cascada, mirador, lago u hoces es tipo "parque". Si no conoces con seguridad ninguno real en ese pueblo, no lo inventes.
      - La alternativa por si cambia el tiempo va dentro de la descripción, nunca como parada extra.
      ${ampliado
    ? '- En la zona que eligió no había nada, así que ahora vale toda la provincia: dale lo pedido, lo más cerca posible de ese punto. Si lo que pide no existe en ninguna parte, propón la cosa real más parecida (la misma clase de actividad) y pon "parecido": true en esa parada. Nunca inventes un sitio ni un evento; si no hay nada ni parecido, devuelve [].'
    : '- Si no hay nada real que cumpla lo pedido ese día, devuelve [] en vez de rellenar con otras cosas.'}
      - Una ruta para caminar o en bici no es una carrera, ni al revés. Si pide caminar o una ruta y no hay ninguna guiada en la agenda, propón una ruta real que se pueda hacer cualquier día (tipo "ruta", con el nombre con el que se conoce). Una carrera, un trail o un torneo solo si está en la agenda.
      - Antes de responder, repasa la lista: cada parada tiene que corresponder a algo que ha pedido. Si pide "tapeo y cenar", son esas dos: no añadas mercados, visitas ni exposiciones porque estén en la agenda.
      INSTRUCCIONES:
      ${instruccionBusqueda}
      2. No inventes nada. No te salgas del radio ni de la provincia de León: nada de Zamora, Asturias, Palencia, Galicia ni otras provincias, aunque estén cerca. Si lo que pide es en otra provincia, devuelve []. No repitas el mismo sitio o evento con otro nombre. Ordena las paradas por hora.
      ABIERTO ESE DÍA: solo sitios que abran la fecha del plan y a la hora de la parada. Fuera de mayo a septiembre no propongas chiringuitos, merenderos, piscinas, quioscos ni terrazas de verano: suelen estar cerrados aunque Google diga otra cosa.
      BARES Y RESTAURANTES: si no conoces con seguridad uno real en esa zona (pasa mucho en los pueblos), no te inventes el nombre: pon de título el tipo y el pueblo (por ejemplo "Restaurante en Boñar") y lo buscamos en Google Maps. En su descripción no inventes especialidades, platos, premios ni historia.
      3. Devuelve SOLO JSON estricto con este formato:
      [{"hora": "12:00", "titulo": "Nombre Oficial", "descripcion": "Descripción del sitio.", "precio": "10€", "resenas": "4.5/5", "transporte": "5 min andando", "lat": 42.59, "lon": -5.56, "tipo": "bar", "lugar": null, "telefono": "No disponible", "web": "No disponible", "horario": "12:00 - 16:00", "fuente": "URL del evento o null"}]
      "lugar": si la parada es un evento, ruta, mercadillo, concierto o similar, el local, plaza o recinto CONCRETO donde se celebra o empieza (por ejemplo "Bar Rebote", "Plaza de San Martín"); para un bar, restaurante o negocio normal, null.
      "precio": solo el importe de esa parada, corto ("12€", "10-15€" o "Gratis"), sin explicaciones ni paréntesis. Si la parada es comer o cenar, es lo que cuesta comer allí, no una consumición.
      "tipo" es uno de: bar, restaurante, cafeteria, discoteca, monumento, parque, museo, exposicion, concierto, teatro, mercadillo, feria, fiesta, festival, evento, ruta, deporte.
    `;

  // Todas las paradas se comprueban A LA VEZ en Google Places (antes, una detrás de otra):
  // el resultado es el mismo y en el mismo orden, pero tarda lo que la más lenta, no la suma de todas.
  const contexto = { fecha, lat, lon, radio, priceLevelObjetivo, nombreZona, mapsKey: MAPS_KEY, limite: inicio + msTotal, fuentes: conGoogle ? null : new Set(agendaDelDia.map((e) => e.fuente).filter(Boolean)) };
  const rutaValidada = [];
  let problemaGlobal = null, fueraDeProvincia = 0, uso = null, sinIAFaltan = null, faltanIA = [];

  // Plan B (24-11-2026): sin saldo, sin clave, con el tope de gasto del día o con la IA caída, el plan sale igual sin IA
  const conIA = async () => {
    // Gemini (o Claude con Gemini de reserva, lib/ia.js). Si un modelo está saturado, prueba otro (lib/gemini.js)
    const respuesta = await llamarIA(prompt, { sistema: REGLA_DATOS, para: 'usuario', tarea: 'planes', temperatura: 0.2, google: conGoogle, json: !conGoogle, msMax: Math.min(50000, inicio + Math.min(msIA, MS_IA_MAX) - Date.now()) });
    uso = respuesta.uso;
    const rutaBruta = extraerJSON(respuesta.texto, '[');
    if (!rutaBruta) throw new SyntaxError('La IA no devolvió una lista de paradas');
    // Lista vacía = no hay nada real que cumpla lo pedido: mejor decirlo que rellenar con otras cosas
    // (si pidió «4 bares», no: esos se buscan abajo entre los locales reales de la zona)
    // (ni si pidió locales concretos, «cenar y salir de fiesta»: también se buscan abajo)
    if (rutaBruta.length === 0 && !pedido && !localesPedidos(apetece).length) return { exito: false, vacio: true, uso, mensaje: `No hemos encontrado nada real que encaje con «${String(apetece || 'lo que pides').slice(0, 60)}» ese día 🦁 Prueba con otra fecha o amplía el radio.` };

    const paradasIA = ajustarFiesta(quitarLocalesNoPedidos(quitarNoPedidas(rutaBruta
      .filter((p) => p && typeof p === 'object' && typeof p.titulo === 'string' && p.titulo.trim()), apetece), apetece), apetece, contexto.fuentes, agendaDelDia)
      .map((p) => conCoordenadasDeAgenda(p, agendaDelDia));
    const enriquecidas = await Promise.all(paradasIA.map((p) => enriquecerSeguro(p, contexto)));
    // Dos bares que Google lleva al mismo local (pasa con «Bar en Boñar» o con nombres que no conoce) eran antes UNO solo
    await separarRepetidos(enriquecidas, paradasIA, contexto);

    for (const { parada, problemaConfigPlaces } of enriquecidas) {
      if (problemaConfigPlaces) problemaGlobal = problemaConfigPlaces;
      // Lo que Google sitúa fuera de la provincia no entra (p. ej. un bar de Benavente con radio grande desde La Bañeza)
      if (parada && enProvinciaLeon(parada.lat, parada.lon)) rutaValidada.push(parada);
      else if (parada) fueraDeProvincia++;
    }

    // Pidió 4 bares y la IA (o Google) dejó menos: se completa con locales reales del radio, primero los ya comprobados
    if (pedido) await completarPedido(rutaValidada, pedido, { sitios, contexto, fecha });
    // Pidió cenar y salir de fiesta y falta alguno (la IA no lo puso, o estaba cerrado): se busca uno abierto a su hora
    faltanIA = await completarLocalesPedidos(rutaValidada, apetece, pedido, { sitios, contexto, fecha });
    return null;
  };
  const sinLaIA = async () => {
    const r = await montarSinIA({ peticion, agenda: agendaDelDia, sitios, contexto });
    rutaValidada.splice(0, rutaValidada.length, ...r.plan);
    sinIAFaltan = r.faltan;
  };

  if (sinIA) await sinLaIA();
  else {
    try {
      const corte = await conIA();
      if (corte) return corte;
    } catch (e) {
      if (!esFalloIA(e)) throw e;
      console.warn('[plan] sin IA:', e?.message || e, (e?.fallos || []).join(' | '));
      rutaValidada.splice(0);
      problemaGlobal = null;
      fueraDeProvincia = 0;
      faltanIA = [];
      await sinLaIA();
    }
  }
  const hechoSinIA = sinIAFaltan !== null;

  // Si todo lo que salió era de fuera, el plan no es de León: se dice claro
  if (rutaValidada.length === 0 && fueraDeProvincia) return { exito: false, uso, mensaje: AVISO_MAPA.replace('Mueve el punto del mapa dentro de la provincia', 'Pide algo de la provincia') };
  if (rutaValidada.length === 0) return { exito: false, vacio: !problemaGlobal, uso, sinIA: hechoSinIA, mensaje: problemaGlobal ? MENSAJE_GOOGLE_NO_RESPONDE : hechoSinIA ? `No hemos encontrado ${sinIAFaltan?.[0] || 'sitios comprobados'} en esa zona 🦁 Prueba con más radio o con otra fecha.` : "No encontramos locales reales en esa zona. Amplía el radio." };

  const rutaFinal = ajustarAlPresupuesto(rutaValidada, presupuestoMax, pedido?.n || 1);
  if (rutaFinal.length === 0) return { exito: false, uso, mensaje: "Presupuesto muy bajo para esta zona." };

  // Paradas en orden cronológico y sin repetir el mismo sitio con otro nombre
  const sinRepetir = deduplicar(rutaFinal.map((p) => ({ ...p, categoria: p.tipo })));
  rutaFinal.splice(0, rutaFinal.length, ...sinRepetir.map(({ categoria, ...p }) => p));
  quitarSitioDeSuEvento(rutaFinal);
  rutaFinal.sort((a, b) => (leerHora(a.hora).min ?? 24 * 60) - (leerHora(b.hora).min ?? 24 * 60));
  // Paradas seguidas a 15 min andando como mucho (R9): se acerca el local que queda lejos o sale la parada que sobra
  await acercarParadas(rutaFinal, apetece, { contexto, pedido, presupuestoMax });

  // El resto de la agenda de ese día que no ha entrado en el plan ("Más cosas ese día")
  // (sin lo que ya está en la ruta, aunque tenga otro nombre, y ordenado por hora)
  // Si el plan es algo concreto (1-2 paradas), solo cosas parecidas a lo pedido, no toda la agenda
  // Si pregunta «qué hay hoy», se enseña toda la agenda (no solo lo parecido) y lo de ese día va antes que lo de siempre
  const restoAgenda = (agendaPedida ? agendaDelDia : filtrarMasEseDia(agendaDelDia, rutaFinal, apetece))
    .filter((e) => !rutaFinal.some((p) => mismoEvento(e, { titulo: p.titulo, lugar: p.lugar, hora: p.hora, categoria: p.tipo })));
  const masEseDia = elegirMasEseDia(restoAgenda, agendaPedida ? 20 : 12);

  const aviso = avisoSinIA(hechoSinIA ? sinIAFaltan : faltanIA);
  return { exito: true, plan: rutaFinal, prevision: previsionTiempo, masEseDia, nombreZona, uso, ...(hechoSinIA ? { sinIA: true } : {}), ...(busquedaPendiente ? { busquedaPendiente: true } : {}), ...(aviso ? { aviso } : {}) };
}
