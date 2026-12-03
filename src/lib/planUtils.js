// ============ UTILIDADES COMPARTIDAS ============
// Usado por app/api/plan/route.js (generar plan) y app/api/retocar/route.js (cambiar una parada).
import { createHash } from 'node:crypto';
import { comando, enSegundoPlano, guardarJSON, leerJSON, sinRomper } from './almacen';
import { direccionEnLeon, enProvinciaLeon } from './provincia';
import { bonito, mismoSitioDeEvento, mismoSitioNatural, seParecen, slug } from './nombres';
import { rutaConocida } from './rutas';
import { blindarParada } from './blindaje';
import { registrar } from './estadisticas';
import { contarGoogle } from './contadorGoogle';
import { webDeAqui } from './fiables';

// Tiempo máximo de cada servicio externo. Si uno se cuelga, esa parte se salta (sin foto, sin Street View...)
// en vez de agotar el minuto que da Vercel y dejar a la persona sin plan.
// Con "limite" (marca de tiempo), además, nunca se espera más allá de ese momento.
const MS = { places: 8000, detalles: 6000, foto: 4000, streetView: 4000, geocoding: 5000, tiempo: 5000 };
const conLimite = (ms, limite = Infinity) => ({ signal: AbortSignal.timeout(Math.max(300, Math.min(ms, limite - Date.now()))) });

// ---------- Lo que llega del formulario ----------
// Números de verdad (nada de texto colado en el prompt) y dentro de los límites que ya pone la propia web.
const numeroEntre = (v, min, max, porDefecto) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : porDefecto;
};
const esFechaISO = (f) => typeof f === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(f);

// Devuelve los datos limpios, o { error } con el mensaje para la persona
export function leerPeticionPlan(body) {
  const b = body && typeof body === 'object' ? body : {};
  if (!esFechaISO(b.fecha)) return { error: '¡Necesito una fecha!' };
  const lat = Number(b.lat), lon = Number(b.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return { error: 'Elige un punto en el mapa para el plan.' };
  }
  return {
    fecha: b.fecha, lat, lon,
    radio: numeroEntre(b.radio, 1, 150, 15),
    presupuestoMin: numeroEntre(b.presupuestoMin, 0, 10000, 0),
    presupuestoMax: numeroEntre(b.presupuestoMax, 0, 10000, 0),
    apetece: String(b.apetece ?? '').slice(0, 600),
  };
}

// Distancia en km entre dos puntos (fórmula de Haversine)
export function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

// Convierte el rango de presupuesto del usuario (€) a la escala price_level de Google (0-4)
export function presupuestoAPriceLevel(presupuestoMin, presupuestoMax) {
  const medio = (Number(presupuestoMin) + Number(presupuestoMax)) / 2;
  if (medio <= 10) return 0;
  if (medio <= 25) return 1;
  if (medio <= 50) return 2;
  if (medio <= 100) return 3;
  return 4;
}

// Extrae un número (€) de textos como "6€", "10-15€" o "Gratis"
export function parsePrecio(precioStr) {
  if (!precioStr) return 0;
  const texto = precioStr.toString().toLowerCase();
  if (texto.includes('grat') || texto.includes('free')) return 0;
  const numeros = texto.match(/\d+([.,]\d+)?/g);
  if (!numeros || numeros.length === 0) return 0;
  const valores = numeros.map(n => parseFloat(n.replace(',', '.')));
  return valores.reduce((a, b) => a + b, 0) / valores.length;
}

// Deja el precio que escribe la IA en lo que se lee de un vistazo: "3,50€ (estimado por 1 consumición...)" → "3,50€".
// También evita que los números de la nota cuenten en parsePrecio y que el catálogo guarde esos textos.
export function limpiarPrecio(precio) {
  if (precio == null) return precio;
  const texto = String(precio).trim();
  if (/gratis|gratuit|entrada libre|^0\s*€?$/i.test(texto)) return 'Gratis';
  const sinNota = texto.replace(/\s*[([].*$/s, '').trim() || texto;
  if (sinNota.length <= 24) return sinNota;
  const importe = sinNota.match(/\d+(?:[.,]\d+)?(?:\s*[-–]\s*\d+(?:[.,]\d+)?)?\s*€/);
  return importe ? importe[0] : sinNota;
}

// Un precio que no cuadra con el sitio: «5€» por cenar en un restaurante (salía en el plan sin IA del 24-11 porque el
// catálogo guarda la consumición de otro plan) o «2€» de entrada a una discoteca. Se cambia por lo típico de ese tipo
// de sitio y, si Google dice lo caro que es (price_level), por su tramo. El resto se deja como está.
const MINIMO_CREIBLE = { restaurante: 10, discoteca: 5 };
const TRAMO_RESTAURANTE = ['10-15€', '10-20€', '20-35€', '35-60€', '60€ o más'];
const TIPICO = { restaurante: '15-25€', discoteca: '8-12€' };
export function precioCreible(tipo, precio, priceLevel = null) {
  const t = String(tipo || '').toLowerCase();
  if (!(t in MINIMO_CREIBLE)) return precio;
  const numeros = String(precio ?? '').match(/\d+(?:[.,]\d+)?/g)?.map((n) => Number(n.replace(',', '.'))) || [];
  if (numeros.length && Math.max(...numeros) >= MINIMO_CREIBLE[t]) return precio;
  if (/gratis/i.test(String(precio || '')) && t === 'discoteca') return precio; // entrada libre: puede ser verdad
  return t === 'restaurante' && Number.isInteger(priceLevel) && TRAMO_RESTAURANTE[priceLevel] ? TRAMO_RESTAURANTE[priceLevel] : TIPICO[t];
}

// Puntúa un candidato de Google Places según valoración, popularidad, encaje de presupuesto y distancia real
export function puntuarCandidato(candidato, tipo, lat, lon, priceLevelObjetivo, radio) {
  if (!candidato || !candidato.geometry) return -Infinity;

  const rating = candidato.rating || 0;
  const numResenas = candidato.user_ratings_total || 0;
  const popularidad = Math.min(Math.log10(numResenas + 1) / 3, 1);

  const distanciaKm = haversineKm(lat, lon, candidato.geometry.location.lat, candidato.geometry.location.lng);
  const distanciaNormalizada = Math.max(0, 1 - distanciaKm / Math.max(Number(radio), 1));

  let encajePresupuesto = 0.5;
  if (typeof candidato.price_level === 'number') {
    const diferencia = Math.abs(candidato.price_level - priceLevelObjetivo);
    encajePresupuesto = Math.max(0, 1 - diferencia / 4);
  }

  const esSitioFijo = tipo === 'monumento' || tipo === 'parque';

  if (esSitioFijo) {
    return (rating / 5) * 0.55 + popularidad * 0.15 + distanciaNormalizada * 0.25 + encajePresupuesto * 0.05;
  }

  return (rating / 5) * 0.4 + popularidad * 0.15 + encajePresupuesto * 0.25 + distanciaNormalizada * 0.2;
}

// Recorta el itinerario quitando las paradas más caras hasta caber en el presupuesto TOTAL.
// minimo: si ha pedido un número de sitios («4 bares»), no se baja de ahí aunque el total se pase un poco:
// es lo que ha pedido, y la IA ya conoce el presupuesto.
export function ajustarAlPresupuesto(paradas, presupuestoMax, minimo = 1) {
  let lista = [...paradas];
  let total = lista.reduce((suma, p) => suma + parsePrecio(p.precio), 0);
  const suelo = Math.max(1, Number(minimo) || 1);

  while (total > Number(presupuestoMax) && lista.length > suelo) {
    let indiceMasCaro = 0;
    let precioMasCaro = -1;
    lista.forEach((p, i) => {
      const precio = parsePrecio(p.precio);
      if (precio > precioMasCaro) {
        precioMasCaro = precio;
        indiceMasCaro = i;
      }
    });
    total -= precioMasCaro;
    lista.splice(indiceMasCaro, 1);
  }

  if (total > Number(presupuestoMax) && suelo === 1) return [];
  return lista;
}

// Averigua el nombre real de la localidad (pueblo/ciudad) donde está el punto elegido en el mapa.
// El resultado se guarda una semana por punto (redondeado a ~10 m): casi todo el mundo parte del centro
// de León o de un pueblo buscado por nombre, así que la mayoría de planes no gastan cuota de Geocoding.
export async function obtenerLocalidad(lat, lon, mapsKey) {
  const claveCache = `geo:${Number(lat).toFixed(4)},${Number(lon).toFixed(4)}`;
  const enCache = await sinRomper(comando(['GET', claveCache]), 'geocoding caché');
  if (enCache) return enCache;
  const nombre = await geocodificar(lat, lon, mapsKey);
  if (nombre) await sinRomper(comando(['SET', claveCache, nombre, 'EX', 7 * 24 * 3600]), 'geocoding caché');
  return nombre;
}

async function geocodificar(lat, lon, mapsKey) {
  try {
    const geoUrl = `https://maps.googleapis.com/maps/api/geocode/json?latlng=${lat},${lon}&key=${mapsKey}&language=es`;
    contarGoogle('geocoding');
    const res = await fetch(geoUrl, conLimite(MS.geocoding));
    const data = await res.json();

    if (data.status && data.status !== 'OK') {
      console.error(`[Geocoding] status="${data.status}": ${data.error_message || ''}`);
      return null;
    }

    if (data.results && data.results.length > 0) {
      const componentes = data.results[0].address_components;
      const candidato =
        componentes.find(c => c.types.includes('locality')) ||
        componentes.find(c => c.types.includes('administrative_area_level_3')) ||
        componentes.find(c => c.types.includes('administrative_area_level_2'));
      if (candidato) return candidato.long_name;
    }
  } catch (e) {
    console.error("Error en geocodificación inversa:", e);
  }
  return null;
}

// Traduce los códigos meteorológicos oficiales (WMO) que da Open-Meteo a texto en español
export const WMO_A_TEXTO = {
  0: 'Cielo despejado', 1: 'Mayormente despejado', 2: 'Parcialmente nublado', 3: 'Nublado',
  45: 'Niebla', 48: 'Niebla con escarcha',
  51: 'Llovizna ligera', 53: 'Llovizna moderada', 55: 'Llovizna intensa',
  56: 'Llovizna helada', 57: 'Llovizna helada intensa',
  61: 'Lluvia ligera', 63: 'Lluvia moderada', 65: 'Lluvia intensa',
  66: 'Lluvia helada', 67: 'Lluvia helada intensa',
  71: 'Nevada ligera', 73: 'Nevada moderada', 75: 'Nevada intensa', 77: 'Granos de nieve',
  80: 'Chubascos ligeros', 81: 'Chubascos moderados', 82: 'Chubascos violentos',
  85: 'Chubascos de nieve ligeros', 86: 'Chubascos de nieve intensos',
  95: 'Tormenta', 96: 'Tormenta con granizo', 99: 'Tormenta con granizo intenso',
};

// Consulta la previsión real del tiempo (Open-Meteo, gratis, sin API key) para el punto y fecha del plan.
// ¿Es un día malo para estar fuera? Solo cambia cuánto se avisa en el plan, nunca lo que se propone.
// El código del tiempo no basta ("Chubascos ligeros" pueden ser 17 horas de lluvia) y el frío no cuenta:
// en León bloquearía los planes de naturaleza medio año. Umbrales provisionales.
const CODIGOS_DIA_MALO = new Set([65, 67, 75, 82, 86, 95, 96, 99]); // lluvia y nieve intensas, tormenta
export function clasificarTiempo({ codigo, lluviaMm, horasLluvia, rachaKmh } = {}) {
  const malo = CODIGOS_DIA_MALO.has(codigo) || lluviaMm >= 5 || horasLluvia >= 10 || rachaKmh >= 50;
  return malo ? 'malo' : 'normal';
}

export async function obtenerPrevisionTiempo(lat, lon, fecha) {
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_hours,wind_gusts_10m_max&timezone=Europe%2FMadrid&start_date=${fecha}&end_date=${fecha}`;
    const res = await fetch(url, conLimite(MS.tiempo));
    const data = await res.json();

    if (data.error) {
      console.error(`[Open-Meteo] error: ${data.reason || JSON.stringify(data)}`);
      return null;
    }

    if (data.daily && data.daily.weather_code && data.daily.weather_code.length > 0) {
      const codigo = data.daily.weather_code[0];
      const tMax = Math.round(data.daily.temperature_2m_max[0]);
      const tMin = Math.round(data.daily.temperature_2m_min[0]);
      const descripcion = WMO_A_TEXTO[codigo] || 'Previsión no disponible';
      return {
        texto: `${descripcion}, entre ${tMin}°C y ${tMax}°C`,
        dia: clasificarTiempo({ codigo, lluviaMm: data.daily.precipitation_sum?.[0], horasLluvia: data.daily.precipitation_hours?.[0], rachaKmh: data.daily.wind_gusts_10m_max?.[0] }),
      };
    }
  } catch (e) {
    console.error("Error obteniendo la previsión del tiempo (Open-Meteo):", e);
  }
  return null;
}

// Foto de Wikimedia Commons de un sitio con nombre (un monumento, un museo, el local de un evento), solo si es suya.
// 25-11-2026, Alejandro: «que las fotos que salgan estén bien o sean coherentes». Antes valía el primer resultado de la
// búsqueda, y si no había, una genérica en inglés («restaurant table food Spain»). En 40 eventos de la agenda sin foto de
// Google salió 1 coherente (la Catedral): 11 eran PDF de libros viejos («Cosas de España») y 28 genéricas de otros países
// (el parlamento de Columbia Británica, un mercado de Bangladés). Ahora solo vale una imagen cuyo nombre lleva el nombre
// entero del sitio y que está hecha en la provincia (por su posición en Wikimedia): «Universidad de Guanajuato (León)» es de
// León de México, y «Carnaval San Francisco» no es el Teatro San Francisco.
// (Wikimedia pide identificarse con un User-Agent propio en TODAS las llamadas)
const CABECERAS_COMMONS = { 'User-Agent': 'CazurronicsPlanner/10.0' };
const ES_IMAGEN = /\.(?:jpe?g|png|webp)$/i;
const SIN_NOMBRE = new Set(['del', 'las', 'los', 'por', 'con', 'para', 'visita', 'visitas', 'guiada', 'paseo', 'ruta', 'rutas', 'espana', 'provincia', 'file', 'archivo']);
export function fotoEsDelSitio(archivo, nombre) {
  const titulo = String(archivo || '').replace(/^(?:File|Archivo):/i, '');
  if (!ES_IMAGEN.test(titulo)) return false;
  const delArchivo = new Set(slug(titulo).split('-'));
  const palabras = [...new Set(slug(nombre).split('-').filter((w) => w.length >= 3 && !SIN_NOMBRE.has(w)))];
  return palabras.length > 0 && palabras.every((w) => delArchivo.has(w));
}
export async function buscarFotoCommons(nombre, zona, limite) {
  if (!String(nombre || '').trim()) return null;
  try {
    // «un punto de la provincia de León» (sin pueblo conocido) no ayuda a buscar
    const conZona = zona && !/^un punto/i.test(zona) && !slug(nombre).includes(slug(zona));
    const query = conZona ? `${nombre} ${zona}` : String(nombre);
    const commonsRes = await fetch(`https://commons.wikimedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srnamespace=6&srlimit=10&format=json`, {
      headers: CABECERAS_COMMONS, ...conLimite(MS.foto, limite),
    });
    const commonsData = await commonsRes.json();
    const candidatos = (commonsData.query?.search || []).map((r) => r.title).filter((t) => fotoEsDelSitio(t, nombre));
    if (!candidatos.length) return null;
    // Una sola llamada para todos: dónde se hizo cada foto y su dirección
    const fileInfoRes = await fetch(`https://commons.wikimedia.org/w/api.php?action=query&titles=${encodeURIComponent(candidatos.join('|'))}&prop=coordinates|imageinfo&iiprop=url&format=json`, {
      headers: CABECERAS_COMMONS, ...conLimite(MS.foto, limite),
    });
    const paginas = Object.values((await fileInfoRes.json()).query?.pages || {});
    for (const t of candidatos) {
      const pagina = paginas.find((x) => x.title === t);
      const c = pagina?.coordinates?.[0];
      if (c && enProvinciaLeon(c.lat, c.lon) && pagina.imageinfo?.[0]?.url) return pagina.imageinfo[0].url;
    }
  } catch (e) {
    console.error("Error buscando foto en Wikimedia Commons:", e);
  }
  return null;
}

// Foto de serie (Unsplash, licencia libre) cuando no hay foto del sitio. Alejandro, 25-11-2026: «quiero foto para todo, pero
// si no encuentra que ponga una de serie relacionada con lo que es». Una por tipo de plan, elegidas y revisadas a mano: no
// enseñan ningún sitio concreto (ni una catedral, ni un estadio reconocible), solo de qué va (un libro, un escenario, unas tapas).
const DE_SERIE = {
  libro: 'photo-1553447977-754f9430685c', charla: 'photo-1540575467063-178a50c2df87', teatro: 'photo-1562329265-95a6d7a83440',
  cine: 'photo-1574267432553-4b4628081c31', danza: 'photo-1550026593-cb89847b168d', exposicion: 'photo-1606819717115-9159c900370b',
  museo: 'photo-1761563071832-e548e022a706', monumento: 'photo-1534445291134-f70b7a81f691', mercadillo: 'photo-1533900298318-6b8da08a523e',
  feria: 'photo-1724562834182-4d4f9b579f93', fiesta: 'photo-1546148217-293f105f5e6a', deporte: 'photo-1546608235-3310a2494cdf',
  infantil: 'photo-1560831340-b9679dc9e9f0', gastronomia: 'photo-1510812431401-41d2bd2722f3', ruta: 'photo-1676782778930-11b311ec5134',
  parque: 'photo-1766766786108-6c98d82a26eb', bar: 'photo-1625418277638-6db2d521a78c', restaurante: 'photo-1414235077428-338989a2e8c0',
  cafeteria: 'photo-1509042239860-f550ce710b93', discoteca: 'photo-1545128485-c400e7702796', evento: 'photo-1788149903141-d53b08f6f38a',
  concierto: 'photo-1524368535928-5b5e00ddc76b', navidad: 'photo-1513201025652-45a8a3f21311', mercadoNavidad: 'photo-1575659458448-27b1d2836de2',
};
// De qué va, por lo que dice el título (en este orden: «Concierto de Navidad» es un concierto; «Mercado de Navidad», navideño)
const TEMA_DE_SERIE = [
  ['mercadoNavidad', /\b(?:mercad\w*|feria|mercadillo)\b.*\bnavid|\bnavid\w*.*\b(?:mercad\w*|mercadillo)\b/],
  ['gastronomia', /gastronom|\btapas?\b|\bvinos?\b|\bcatas?\b|degustacion|matanza|cocido|botillo|cecina|pinchos?\b/],
  ['libro', /\blibros?\b|literari|literatura|poesia|poetas?\b|novela|\blectura|escritor|relatos|club de lectura/],
  ['charla', /charla|conferencia|coloquio|ponencia|mesa redonda|tertulia|debate|seminario|jornadas?\b/],
  ['cine', /\bcine|pelicula|proyeccion|cortometraje|documental/],
  ['danza', /\bdanza|ballet/],
  ['teatro', /teatro|monologo|\bmagia|circo|zarzuela|musical\b|titeres|marionetas/],
  ['concierto', /concierto|\bmusica|orquesta|\bcoro\b|recital|\bjazz|\brock\b|flamenco|\bbanda\b/],
  ['exposicion', /exposicion|\bmuestra\b|pintura|fotografia|escultura/],
  ['infantil', /infantil|\bninos|\bninas|familiar|\bpeques|cuentacuentos|\btaller/],
  ['navidad', /navid|navide|\bbelen|alumbrado|cabalgata|reyes magos/],
  ['mercadillo', /mercad|\brastro\b/],
  ['feria', /\bferias?\b|artesan/],
  ['fiesta', /fiestas?\b|romeria|verbena|magosto|patronal|carnaval|fuegos artificiales/],
  ['deporte', /deporte|partido|futbol|baloncesto|balonmano|carrera|marcha|\btrail|maraton|\bcross\b|torneo/],
];
const TEMA_POR_TIPO = {
  bar: 'bar', taberna: 'bar', sidreria: 'bar', 'sidrería': 'bar', restaurante: 'restaurante', cafeteria: 'cafeteria', 'cafetería': 'cafeteria',
  discoteca: 'discoteca', pub: 'discoteca', museo: 'museo', monumento: 'monumento', parque: 'parque', ruta: 'ruta', deporte: 'deporte',
  concierto: 'concierto', festival: 'concierto', teatro: 'teatro', exposicion: 'exposicion', mercadillo: 'mercadillo', feria: 'feria',
  fiesta: 'fiesta', gastronomia: 'gastronomia',
};
export function temaDeSerie(parada) {
  const tipo = String(parada?.tipo || '').toLowerCase();
  // Un bar es un bar aunque se llame «La Bodega del Rock»
  if (necesitaFicha(tipo)) return TEMA_POR_TIPO[tipo] || 'bar';
  const texto = `${parada?.titulo || ''} ${parada?.categoria || ''}`.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9ñ]+/g, ' ');
  return TEMA_DE_SERIE.find(([, re]) => re.test(texto))?.[0] || TEMA_POR_TIPO[tipo] || 'evento';
}
export const fotoDeSerie = (parada) => `https://images.unsplash.com/${DE_SERIE[temaDeSerie(parada)]}?auto=format&fit=crop&w=800&q=70`;

// NUEVO: comprueba si Google tiene cobertura de Street View en ese punto (la consulta a "metadata" es
// gratuita, no gasta cuota) y, si la hay, devuelve la URL de la imagen real de esa calle.
// OJO: la clave del iframe acaba en el navegador, así que solo puede ser STREET_VIEW_API_KEY, restringida a tu dominio
// y a Maps Embed en Google Cloud. La de Maps o la de Gemini no salen nunca del servidor: sin esa clave, no hay vista 360º.
export async function obtenerStreetView(lat, lon, limite) {
  try {
    const svKey = process.env.STREET_VIEW_API_KEY;
    if (!svKey) return null;
    // Solo panoramas de calle (no fotos 360º de interiores que sube la gente) y a 60 m como mucho del local
    const metaUrl = `https://maps.googleapis.com/maps/api/streetview/metadata?location=${lat},${lon}&radius=60&source=outdoor&key=${svKey}`;
    const metaRes = await fetch(metaUrl, conLimite(MS.streetView, limite));
    const metaData = await metaRes.json();

    if (metaData.status === 'OK' && metaData.pano_id) {
      // El panorama exacto que ha encontrado Google, con la cámara mirando al local (antes salía otra calle o una pared)
      const desde = metaData.location;
      const rumbo = desde ? Math.round(rumboHacia(desde.lat, desde.lng, Number(lat), Number(lon))) : null;
      return `https://www.google.com/maps/embed/v1/streetview?key=${svKey}&pano=${encodeURIComponent(metaData.pano_id)}${rumbo != null ? `&heading=${rumbo}` : ''}&pitch=5&fov=80`;
    }
  } catch (e) {
    console.error("Error consultando Street View:", e);
  }
  return null;
}

// Hacia dónde hay que mirar (grados desde el norte) para ver el punto B estando en A
export function rumboHacia(lat1, lon1, lat2, lon2) {
  const rad = Math.PI / 180;
  const y = Math.sin((lon2 - lon1) * rad) * Math.cos(lat2 * rad);
  const x = Math.cos(lat1 * rad) * Math.sin(lat2 * rad) - Math.sin(lat1 * rad) * Math.cos(lat2 * rad) * Math.cos((lon2 - lon1) * rad);
  return ((Math.atan2(y, x) / rad) + 360) % 360;
}

// Tipos para los que aceptamos una ubicación aproximada (la del centro elegido, o la que estime la IA)
// cuando Google Places no tiene una ficha de negocio exacta. No aplica a bar/restaurante/discoteca.
export const TIPOS_UBICACION_FLEXIBLE = ['concierto', 'mercadillo', 'fiesta', 'evento', 'monumento', 'parque'];
// Paradas que son un evento con fecha (se celebran EN un sitio): se buscan en Google por su local
export const TIPOS_EVENTO = ['concierto', 'fiesta', 'mercadillo', 'evento', 'teatro', 'exposicion', 'feria', 'festival', 'gastronomia'];

// NUEVO: solo los negocios de hostelería EXIGEN ficha real en Google Places. Antes, una exposición,
// una feria, un teatro o una ruta sin ficha se descartaban y el plan se quedaba en bares y restaurantes.
export const TIPOS_CON_FICHA_OBLIGATORIA = ['bar', 'restaurante', 'discoteca', 'cafeteria', 'cafetería', 'pub', 'taberna', 'sidreria', 'sidrería'];
const necesitaFicha = (tipo) => TIPOS_CON_FICHA_OBLIGATORIA.includes(String(tipo || '').toLowerCase());
// Los tipos que se piden a la IA (montarPlan) y los que ya se entienden aquí: lo demás no es un tipo de parada
const TIPOS_DE_PARADA = [...TIPOS_EVENTO, ...TIPOS_CON_FICHA_OBLIGATORIA, 'monumento', 'parque', 'museo', 'ruta', 'deporte'];

// Lo que de verdad sabemos de un local cuando la IA no lo conocía: qué es según Google, dónde está y su nota.
// Sin especialidades, historia ni premios, que es justo lo que se inventaba.
const QUE_ES = [['night_club', 'Discoteca'], ['restaurant', 'Restaurante'], ['bar', 'Bar'], ['cafe', 'Cafetería'], ['bakery', 'Cafetería y panadería']];
const QUE_ES_IA = { bar: 'Bar', restaurante: 'Restaurante', cafeteria: 'Cafetería', 'cafetería': 'Cafetería', discoteca: 'Discoteca', pub: 'Pub', taberna: 'Taberna', sidreria: 'Sidrería', 'sidrería': 'Sidrería' };
const PRECIOS = ['', 'económico', 'de precio medio', 'algo caro', 'caro'];
export function descripcionReal(objetivo, tipo, nombreZona) {
  const tipos = Array.isArray(objetivo?.types) ? objetivo.types : [];
  const que = QUE_ES.find(([k]) => tipos.includes(k))?.[1] || QUE_ES_IA[String(tipo || '').toLowerCase()] || 'Local';
  // "C. Mayor, 3, 24850 Boñar, León, España" → "Boñar"
  const pueblo = String(objetivo?.formatted_address || '').match(/\b24\d{3}\s+([^,]+)/)?.[1]?.trim() || nombreZona;
  const precio = PRECIOS[objetivo?.price_level] || '';
  const frases = [`${que}${precio ? ` ${precio}` : ''}${pueblo ? ` en ${pueblo}` : ''}.`];
  if (typeof objetivo?.rating === 'number' && objetivo.user_ratings_total) {
    frases.push(`Tiene un ${String(objetivo.rating).replace('.', ',')} en Google con ${objetivo.user_ratings_total} reseñas.`);
  }
  frases.push('Lo hemos elegido por su nota en Google y su cercanía.');
  return frases.join(' ');
}

// ---------- Abierto o cerrado ese día ----------
// Google da el horario de cada semana (opening_hours) y el de los próximos 7 días con festivos y cierres
// (current_opening_hours). Con eso se mira si el sitio abre el día del plan y a la hora de la parada.
// true = abierto · false = cerrado seguro · null = no se sabe (sin horario): entonces el sitio se queda.
const aMin = (t) => (/^\d{4}$/.test(String(t || '')) ? Number(String(t).slice(0, 2)) * 60 + Number(String(t).slice(2)) : null);
// "13:30", "13.30 h", "21h" → minutos desde las 00:00 (null si no hay hora)
export function minutoDeHora(hora) {
  const m = String(hora || '').match(/(\d{1,2})(?:[:.h](\d{2}))?/);
  if (!m) return null;
  const min = Number(m[1]) * 60 + Number(m[2] || 0);
  return min <= 24 * 60 ? min : null;
}
const diaSemana = (fecha) => new Date(`${fecha}T12:00:00Z`).getUTCDay();
export function abiertoEse({ fecha, minuto = null, detalle, hoy = null }) {
  if (!detalle || typeof detalle !== 'object') return null;
  if (detalle.business_status && detalle.business_status !== 'OPERATIONAL') return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(fecha || ''))) return null;
  // Los próximos 7 días traen la fecha exacta de cada tramo: ahí se ven los cierres por vacaciones y festivos
  const hoyIso = hoy || new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Madrid' }).format(new Date());
  const dias = Math.round((Date.parse(`${fecha}T12:00:00Z`) - Date.parse(`${hoyIso}T12:00:00Z`)) / 86400000);
  const actuales = detalle.current_opening_hours?.periods;
  const usarActual = Array.isArray(actuales) && actuales.length && dias >= 0 && dias < 7 && actuales.some((p) => p?.open?.date);
  const periodos = usarActual ? actuales : detalle.opening_hours?.periods;
  if (!Array.isArray(periodos) || !periodos.length) return null;
  // Abierto siempre (24 h): un solo tramo el domingo a las 00:00 sin cierre
  if (periodos.some((p) => p?.open && !p.close && aMin(p.open.time) === 0)) return true;
  const d = diaSemana(fecha);
  const delDia = periodos.filter((p) => (usarActual && p?.open?.date ? p.open.date === fecha : p?.open?.day === d));
  // Lo que abrió el día antes y cierra de madrugada (un pub hasta las 3:00) también cuenta para la noche
  const ayer = (d + 6) % 7;
  const deMadrugada = periodos.filter((p) => p?.open?.day === ayer && p?.close && p.close.day === d && (!usarActual || !p.open.date || p.open.date < fecha));
  if (!delDia.length && !deMadrugada.length) return false; // ese día no abre
  if (minuto == null) return delDia.length > 0 || null;
  // Una parada a la 1:00 es de la noche de ese día: cuenta como las 25:00
  const m = minuto < 6 * 60 ? minuto + 24 * 60 : minuto;
  const dentro = (ini, fin) => m >= ini - 15 && m <= fin - 30; // un margen: llegar un poco antes, no a la hora de cerrar
  for (const p of delDia) {
    const ini = aMin(p.open.time), fin0 = aMin(p.close?.time);
    if (ini == null) return null;
    if (fin0 == null) return true;
    const fin = p.close.day !== p.open.day || fin0 <= ini ? fin0 + 24 * 60 : fin0;
    if (dentro(ini, fin)) return true;
  }
  // Por la mañana temprano vale lo que abrió la noche antes (un pub hasta las 6:00)
  for (const p of deMadrugada) {
    const fin = aMin(p.close.time);
    if (fin != null && minuto < 6 * 60 && minuto <= fin - 30) return true;
  }
  return false;
}

// Sitios de temporada (chiringuitos, piscinas, merenderos...): en León abren de mayo a septiembre.
// Fuera de esos meses Google suele seguir enseñando el horario del verano, así que no se proponen.
const DE_TEMPORADA = /\b(chiringuito|merendero|piscinas?|playa fluvial|quiosco|kiosko|kiosco|terraza de verano|camping)\b/;
const quitarTildes = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
export function cerradoPorTemporada(nombre, fecha) {
  const mes = Number(String(fecha || '').slice(5, 7));
  if (!mes || (mes >= 5 && mes <= 9)) return false;
  return DE_TEMPORADA.test(quitarTildes(nombre));
}

// ---------- Lo que ya se ha preguntado a Google, guardado un tiempo ----------
// La misma búsqueda (mismo sitio, misma zona) no vuelve a pagar a Google en 3 días; la ficha de un local
// (teléfono, web, horario) se guarda 1 día para que un cierre o un cambio de horario se note pronto.
const HORAS_BUSQUEDA = 72;
const HORAS_FICHA = 24;
const huella = (t) => createHash('sha1').update(String(t)).digest('base64url').slice(0, 22);
const CAMPOS_RESULTADO = ['place_id', 'name', 'geometry', 'business_status', 'types', 'formatted_address', 'rating', 'user_ratings_total', 'price_level'];
const recortarResultado = (r) => ({ ...Object.fromEntries(CAMPOS_RESULTADO.filter((k) => r?.[k] !== undefined).map((k) => [k, r[k]])), ...(r?.photos?.length ? { photos: [{ photo_reference: r.photos[0].photo_reference }] } : {}) });

async function buscarEnPlaces({ consulta, lat, lon, radioMetros, mapsKey, limite }) {
  const clave = `places:busca:${huella(`${consulta}|${Number(lat).toFixed(3)}|${Number(lon).toFixed(3)}|${radioMetros}`)}`;
  const guardada = await sinRomper(leerJSON(clave), 'places caché');
  if (guardada?.results) return { ...guardada, deCache: true };
  const searchUrl = `https://maps.googleapis.com/maps/api/place/textsearch/json?query=${encodeURIComponent(consulta)}&location=${lat},${lon}&radius=${radioMetros}&language=es&region=es&key=${mapsKey}`;
  contarGoogle('busquedas');
  const res = await fetch(searchUrl, conLimite(MS.places, limite));
  const datos = await res.json();
  // Solo se guarda lo que salió bien (no un fallo de cupo o de clave), y solo los 8 primeros: es lo que se usa
  if (datos?.status === 'OK' || datos?.status === 'ZERO_RESULTS') {
    const corto = { status: datos.status, results: (datos.results || []).slice(0, 8).map(recortarResultado) };
    enSegundoPlano(() => guardarJSON(clave, corto, HORAS_BUSQUEDA * 3600), 'places caché');
    return corto;
  }
  return datos;
}

export async function fichaDePlaces(placeId, mapsKey, limite) {
  const clave = `places:ficha:${String(placeId).replace(/[^\w-]/g, '').slice(0, 200)}`;
  const guardada = await sinRomper(leerJSON(clave), 'places caché');
  if (guardada) return guardada;
  const detailsUrl = `https://maps.googleapis.com/maps/api/place/details/json?place_id=${placeId}&fields=photos,formatted_phone_number,website,opening_hours,current_opening_hours,business_status&language=es&key=${mapsKey}`;
  contarGoogle('fichas');
  const res = await fetch(detailsUrl, conLimite(MS.detalles, limite));
  const datos = await res.json();
  const d = datos?.result;
  if (!d) return null;
  const ficha = {
    formatted_phone_number: d.formatted_phone_number || null,
    website: d.website || null,
    business_status: d.business_status || null,
    opening_hours: d.opening_hours ? { weekday_text: d.opening_hours.weekday_text || [], periods: d.opening_hours.periods || [] } : null,
    current_opening_hours: d.current_opening_hours?.periods ? { periods: d.current_opening_hours.periods } : null,
    photos: d.photos?.length ? [{ photo_reference: d.photos[0].photo_reference }] : [],
  };
  enSegundoPlano(() => guardarJSON(clave, ficha, HORAS_FICHA * 3600), 'places caché');
  return ficha;
}

// Tipos en los que se mira si abren ese día (los eventos van con su propia hora; plazas, rutas y parques no cierran)
const MIRAR_HORARIO = ['bar', 'restaurante', 'discoteca', 'cafeteria', 'cafetería', 'pub', 'taberna', 'sidreria', 'sidrería', 'museo'];

// Dado UNA parada (tal cual la devuelve Gemini) y el contexto de la búsqueda, la enriquece con datos
// reales: coordenadas verificadas, teléfono, web, horario, reseñas, foto real y Street View.
// Devuelve la parada enriquecida, o null si debe descartarse (bar/restaurante/discoteca sin ficha real).
const TIPOS_DE_COMER = ['restaurant', 'bar', 'cafe', 'food', 'meal_takeaway', 'meal_delivery', 'bakery', 'night_club'];
// «C. Azabachería, 6, 24003 León, España» → «C. Azabachería, 6, León». Sin país ni código postal: en un móvil cabe en una línea
export function direccionCorta(direccion) {
  const t = String(direccion || '').replace(/,?\s*(España|Spain)\s*$/i, '').replace(/\b24\d{3}\s+/g, '').replace(/\s+/g, ' ').replace(/^[,\s]+|[,\s]+$/g, '');
  return t.length >= 3 ? t.slice(0, 120) : null;
}

export async function enriquecerParada(paradaOriginal, contexto) {
  const { lat, lon, radio, priceLevelObjetivo, nombreZona, mapsKey, limite, fuentes, fecha = null, excluir = null } = contexto;
  let parada = { ...paradaOriginal };
  parada.precio = limpiarPrecio(parada.precio);

  parada.titulo = String(parada.titulo || '').replace(/,?\s*León,?\s*España/gi, '').replace(/\s*\(parecido\)/gi, '').trim();
  parada.lugar = typeof parada.lugar === 'string' ? parada.lugar.trim().slice(0, 100) : null;
  if (!parada.lugar || /^(null|no|n\/a|no disponible|ninguno)$/i.test(parada.lugar) || parada.lugar.toLowerCase() === parada.titulo.toLowerCase()) parada.lugar = null;
  const queryBusquedaReal = `${parada.titulo}, ${nombreZona}, provincia de León, España`;
  // Rutas y parques que propone la IA por su cuenta solo valen si existen de verdad. Los de la agenda sí se quedan:
  // su fuente está en la lista de la agenda (sin lista, como en los retoques, vale que traiga un enlace)
  const fuenteParada = String(parada.fuente || '');
  const deLaAgenda = fuentes ? fuentes.has(fuenteParada) : /^https?:\/\//i.test(fuenteParada);
  // Vengan de donde vengan, nunca toman los datos de otro sitio: la "Marcha de la Amistad" no está en un pub de León
  const alAireLibre = ['parque', 'ruta', 'deporte'].includes(String(parada.tipo || '').toLowerCase());
  // Una charla de la agenda es un evento aunque la IA le ponga un tipo que no está en la lista («literatura», «otro»;
  // 25-11-2026): con ese tipo se buscaba por el título y la presentación de un libro acabó en la Casa del Libro
  if (deLaAgenda && fuenteParada && !TIPOS_DE_PARADA.includes(String(parada.tipo || '').toLowerCase())) parada.tipo = 'evento';
  // Un concierto, una fiesta o un mercadillo se sitúa por su local («Sala Babylon», «Plaza Mayor»), no por su título:
  // Google no conoce «Concierto de Vangoura» y devolvía cualquier sitio de la zona, con su chincheta (24-11-2026)
  const esDeAgendaTipo = TIPOS_EVENTO.includes(String(parada.tipo || '').toLowerCase());
  // «León» o el nombre del pueblo no es un local: no dice dónde es
  const lugarReal = parada.lugar && ![slug(nombreZona), slug(parada.localidad), 'leon'].includes(slug(parada.lugar)) ? parada.lugar : null;
  const consultaPlaces = esDeAgendaTipo && lugarReal ? `${lugarReal}, ${nombreZona}, provincia de León, España` : queryBusquedaReal;

  let objetivo = null;
  let fotoRealEncontrada = null;
  let ubicacionResuelta = false;
  let problemaConfigPlaces = null;
  const sitioNatural = alAireLibre && !deLaAgenda;
  // Un evento solo toma la ficha de un sitio si es el suyo: "Ruta de la Morcilla" no es "Parrilla Ruta 987"
  const esEvento = ['evento', 'gastronomia'].includes(String(parada.tipo || '').toLowerCase());
  const paraComer = necesitaFicha(parada.tipo);
  let googleRespondio = false; // si Google falla o tarda, no se puede decir que el sitio no exista
  let cerradoEseDia = false; // algún candidato estaba cerrado ese día (o es de temporada): si no queda otro, la parada sale
  let detalleGuardado = null; // la ficha ya leída al mirar el horario: no se vuelve a pedir
  // Un chiringuito o una piscina en noviembre no se propone, lo encuentre Google o no
  if (fecha && cerradoPorTemporada(parada.titulo, fecha)) return { parada: null, problemaConfigPlaces: null, cerrado: true };

  try {
    const radioMetros = Number(radio) * 1000;

    const dataSearch = await buscarEnPlaces({ consulta: consultaPlaces, lat, lon, radioMetros, mapsKey, limite });

    if (dataSearch.status && dataSearch.status !== 'OK' && dataSearch.status !== 'ZERO_RESULTS') {
      console.error(`[Google Places] status="${dataSearch.status}" para "${queryBusquedaReal}": ${dataSearch.error_message || '(sin mensaje adicional)'}`);
      problemaConfigPlaces = `${dataSearch.status}: ${dataSearch.error_message || 'revisa que la Places API esté activada y la clave sea correcta'}`;
    } else {
      googleRespondio = true;
    }

    if (dataSearch.results && dataSearch.results.length > 0) {
      const candidatosEnZona = dataSearch.results.filter(r => {
        // Cerrado para siempre o «cerrado temporalmente» (vacaciones, obras, temporada) en Google: fuera
        if (!r.geometry || r.business_status === 'CLOSED_PERMANENTLY' || r.business_status === 'CLOSED_TEMPORARILY') return false;
        // Un local que ya está en el plan no vale para otra parada: «4 bares» son 4 bares distintos
        if (excluir?.has(r.place_id)) return false;
        // "Restaurante en Vegacervera" no puede acabar en las Hoces de Vegacervera: donde se come, tiene que ser de comer
        if (paraComer && r.types?.length && !r.types.some((t) => TIPOS_DE_COMER.includes(t))) return false;
        // Y al revés: "Ruta por Boñar" no se queda con los datos del Bar Boñar ni de un hostal
        if (alAireLibre && r.types?.some((t) => TIPOS_DE_COMER.includes(t) || t === 'lodging')) return false;
        // Solo sitios que Google sitúa en la provincia de León (por mapa y por código postal 24xxx)
        if (!enProvinciaLeon(r.geometry.location.lat, r.geometry.location.lng) || !direccionEnLeon(r.formatted_address)) return false;
        const distanciaKm = haversineKm(lat, lon, r.geometry.location.lat, r.geometry.location.lng);
        return distanciaKm <= Number(radio) * 1.1;
      });

      // Los candidatos en el orden en que se probarían: el que nombró la IA (si Google lo tiene) y, para comer, si ese
      // está cerrado ese día, los mejores de la zona. Así un cierre no deja el plan sin comida.
      let orden = [];
      if (candidatosEnZona.length > 0) {
        if (esDeAgendaTipo) {
          // Solo el sitio que se llama como su local o como el evento; si no, sin chincheta antes que una equivocada
          const suyo = candidatosEnZona.slice(0, 5).find((r) => r.name && mismoSitioDeEvento({ lugar: lugarReal, titulo: parada.titulo }, r.name));
          orden = suyo ? [suyo] : [];
        } else {
          // Si Google tiene el sitio que nombró la IA, ese y no otro con mejor nota
          const mismoNombre = candidatosEnZona.slice(0, 5).find((r) => r.name && (esEvento ? mismoSitioNatural(`${parada.titulo} ${parada.lugar || ''}`, r.name) : alAireLibre ? mismoSitioNatural(parada.titulo, r.name) : seParecen(parada.titulo, r.name)));
          // Una ruta o un parque que Google no conoce no se cambia por otro sitio: se queda sin ubicar y se descarta abajo.
          // Un museo o un monumento tampoco (el MUSAC no es el Museo de León): cambiar por el mejor valorado solo vale para comer y beber
          const porNota = !paraComer ? [] : [...candidatosEnZona.slice(0, 5)]
            .sort((a, b) => puntuarCandidato(b, parada.tipo, lat, lon, priceLevelObjetivo, radio) - puntuarCandidato(a, parada.tipo, lat, lon, priceLevelObjetivo, radio));
          orden = mismoNombre ? [mismoNombre, ...(paraComer ? porNota.filter((r) => r !== mismoNombre) : [])] : porNota;
        }
      }
      // Se mira si abre ese día y a esa hora. Como mucho 3 candidatos (cada ficha nueva es una consulta a Google)
      const mirar = Boolean(fecha) && MIRAR_HORARIO.includes(String(parada.tipo || '').toLowerCase());
      const minuto = minutoDeHora(parada.hora);
      for (const c of orden.slice(0, mirar ? 3 : 1)) {
        if (fecha && cerradoPorTemporada(c.name, fecha)) { cerradoEseDia = true; continue; }
        if (mirar && c.place_id) {
          const ficha = await fichaDePlaces(c.place_id, mapsKey, limite).catch(() => null);
          if (abiertoEse({ fecha, minuto, detalle: ficha }) === false) { cerradoEseDia = true; continue; }
          detalleGuardado = ficha;
        }
        objetivo = c;
        break;
      }
    }

    if (objetivo) {
      parada.lat = objetivo.geometry.location.lat;
      parada.lon = objetivo.geometry.location.lng;
      ubicacionResuelta = true;
      if (objetivo.place_id) parada.placeId = objetivo.place_id;
      if (objetivo.name) parada.nombreGoogle = objetivo.name; // para comprobar después que es de verdad ese negocio
      if (Array.isArray(objetivo.types)) parada.tiposGoogle = objetivo.types.slice(0, 8); // qué es según Google (bar, restaurante, museo…)
      // La dirección que da Google en la misma búsqueda (0 € más). Antes ninguna parada la llevaba: 14 de 20 planes de
      // prueba fallaban la regla «dónde» (3-12-2026). Un evento conserva su «lugar» (su local); la dirección va aparte
      const direccion = direccionCorta(objetivo.formatted_address);
      if (direccion) parada.direccion = direccion;

      if (typeof objetivo.rating === 'number') {
        parada.resenas = `${objetivo.rating}/5 (${objetivo.user_ratings_total || 0} reseñas)`;
      }
      // «5€» por cenar: el precio de la consumición de otro plan. Va lo típico o el tramo de precio que da Google
      parada.precio = precioCreible(parada.tipo, parada.precio, objetivo.price_level);
      // En los pueblos la IA a veces se inventa un bar ("Mesón El Rincón, famoso por su cecina") y Google
      // devuelve otro que sí existe. La ubicación ya es la del real: el nombre y lo que se cuenta, también.
      if (necesitaFicha(parada.tipo) && objetivo.name && !seParecen(parada.titulo, objetivo.name)) {
        // La alternativa por si cambia el tiempo no depende del local: se conserva
        const alternativa = String(parada.descripcion || '').match(/\(Alternativa[^)]*\)\s*$/)?.[0] || '';
        parada.titulo = bonito(objetivo.name);
        parada.descripcion = `${descripcionReal(objetivo, parada.tipo, nombreZona)}${alternativa ? ` ${alternativa.trim()}` : ''}`;
        parada.lugar = null;
        parada.fuente = null;
      } else if (necesitaFicha(parada.tipo) && objetivo.name && !slug(parada.titulo).includes(slug(objetivo.name))) {
        // Se parecen en alguna palabra pero no es el mismo nombre ("La Casona de Ciñera" y "La Casona de Babia"): manda el de Google
        parada.titulo = bonito(objetivo.name);
      }

      if (objetivo.place_id) {
        try {
          const detalle = detalleGuardado || await fichaDePlaces(objetivo.place_id, mapsKey, limite);
          if (detalle) {
            if (detalle.formatted_phone_number) parada.telefono = detalle.formatted_phone_number;
            if (detalle.website) parada.web = detalle.website;
            if (detalle.opening_hours?.weekday_text?.length) {
              parada.horario = detalle.opening_hours.weekday_text.join(' | ');
            }
            if (detalle.photos && detalle.photos.length > 0) {
              const photoRef = detalle.photos[0].photo_reference;
              // La clave NO viaja al navegador: la foto se pide a nuestra ruta /api/foto, que añade la clave en el servidor
              fotoRealEncontrada = `/api/foto?ref=${encodeURIComponent(photoRef)}`;
            }
          }
        } catch (eDetalle) {
          console.error("Error obteniendo detalles del lugar:", eDetalle);
        }
      }

      if (!fotoRealEncontrada && objetivo.photos && objetivo.photos.length > 0) {
        const photoRef = objetivo.photos[0].photo_reference;
        fotoRealEncontrada = `/api/foto?ref=${encodeURIComponent(photoRef)}`;
      }
    }
  } catch (e) {
    console.error("Error buscando lugar real en Google Places:", e);
  }

  // Todo lo que había estaba cerrado ese día (o era de temporada): mejor sin esa parada que mandar a alguien a una puerta cerrada
  if (!objetivo && cerradoEseDia) return { parada: null, problemaConfigPlaces, cerrado: true };

  // Una ruta señalizada de nuestra lista es real aunque Google no la tenga como sitio: va con sus coordenadas
  const deLaLista = !ubicacionResuelta && sitioNatural ? rutaConocida(parada.titulo) : null;
  if (deLaLista) {
    parada.lat = deLaLista.lat;
    parada.lon = deLaLista.lon;
    ubicacionResuelta = true;
  }
  if (!ubicacionResuelta && sitioNatural && googleRespondio) return { parada: null, problemaConfigPlaces };

  // Sin ficha de Google ni ruta de la lista no sabemos dónde es: la IA pone coordenadas a ojo y la chincheta salía en otra
  // calle (24-11-2026). La parada se queda, con el centro de la zona y «sinUbicar»: el mapa no la pinta y «Cómo llegar»
  // busca por su local o su nombre.
  // Solo se fían las coordenadas que trae nuestro código de una fuente con posición de verdad (datos abiertos de la Junta):
  // coordsFiables lo pone el servidor, nunca la IA (montarPlan lo borra de lo que devuelve Gemini).
  if (!ubicacionResuelta && (TIPOS_UBICACION_FLEXIBLE.includes(parada.tipo) || !necesitaFicha(parada.tipo))) {
    const [la, lo] = [Number(parada.lat), Number(parada.lon)];
    const fiables = parada.coordsFiables && Number.isFinite(la) && Number.isFinite(lo) && haversineKm(lat, lon, la, lo) <= Number(radio) * 1.1;
    parada.lat = fiables ? la : lat;
    parada.lon = fiables ? lo : lon;
    // 3-12-2026: un evento de León (Guanajuato) entró en un plan. Si Google no encuentra su recinto en la zona y la web
    // que lo anuncia no es oficial ni de León, no hay forma de saber que es de aquí: no entra en el plan
    if (!fiables && googleRespondio && deLaAgenda && esDeAgendaTipo && lugarReal && !webDeAqui(fuenteParada)) return { parada: null, problemaConfigPlaces };
    if (!fiables) parada.sinUbicar = true;
    ubicacionResuelta = true;
  }
  delete parada.coordsFiables;

  if (!ubicacionResuelta) {
    return { parada: null, problemaConfigPlaces };
  }

  // La foto de reserva (Wikimedia) y el Street View no dependen el uno del otro: van a la vez
  // Sin foto de Google del sitio, Wikimedia solo para un sitio con nombre propio: el monumento o el museo, o el local de un
  // evento. Un bar o un evento sin local no tienen foto en Wikimedia: mejor sin foto que la de otra cosa.
  const buscarFoto = async () => {
    if (fotoRealEncontrada) return fotoRealEncontrada;
    if (necesitaFicha(parada.tipo)) return null;
    const nombreDelSitio = esDeAgendaTipo ? lugarReal : parada.titulo;
    return buscarFotoCommons(nombreDelSitio, nombreZona, limite);
  };
  // Solo con la posición exacta de Google Places: con un punto aproximado (eventos, rutas, el centro de la zona) la vista
  // enseñaba cualquier otra cosa. Consejo de asesores del 17-11-2026: arreglarla y, donde no hay garantía, no enseñarla.
  const [foto, streetView] = await Promise.all([buscarFoto(), objetivo && !alAireLibre ? obtenerStreetView(parada.lat, parada.lon, limite) : null]);

  // Una parada que llega sin descripción (las que se añaden para completar «4 bares») lleva la ficha propia
  if (!String(parada.descripcion || '').trim()) parada.descripcion = descripcionReal(objetivo, parada.tipo, nombreZona);

  // Sin foto del sitio, una de serie de lo que es (fotoDeSerie: no es del sitio; no se guarda en su ficha)
  parada.fotoOficial = foto || fotoDeSerie(parada);
  if (!foto) parada.fotoDeSerie = true;
  parada.streetView = streetView;

  // Lo que ha escrito la IA (descripción y transporte) se recorta y pierde teléfonos, enlaces y trozos del prompt.
  // Si hay que tirar la descripción, va la ficha propia. Cada vez que salta se cuenta (ia_filtrada) para ver falsos positivos.
  // A los eventos de la agenda comprobada se les dejan teléfonos y enlaces (inscripciones, entradas): son reales.
  if (blindarParada(parada, descripcionReal(objetivo, parada.tipo, nombreZona), { deAgenda: Boolean(fuentes) && deLaAgenda })) enSegundoPlano(() => registrar('ia_filtrada'), 'estadísticas');

  return { parada, problemaConfigPlaces };
}
