import { extraerJSON, mensajeParaUsuario } from '../../../lib/gemini';
import { llamarIA } from '../../../lib/ia';
import { NextResponse } from 'next/server';
import { limpiarParaPrompt, REGLA_DATOS, textoParaPrompt } from '../../../lib/blindaje';
import { presupuestoAPriceLevel, parsePrecio, obtenerLocalidad, enriquecerParada, leerPeticionPlan } from '../../../lib/planUtils';
import { enSegundoPlano, leerJSON, guardarJSON, sinRomper } from '../../../lib/almacen';
import { dentroDelLimite, dentroDelTopeDiario } from '../../../lib/freno';
import { claveLugar, esNegocio, esPrueba, registrarApariciones, sitiosComprobados, sitiosParaPrompt } from '../../../lib/lugares';
import { fueraDeLeon, planesConGoogle } from '../../../lib/montarPlan';
import { enProvinciaLeon } from '../../../lib/provincia';
import { registrar } from '../../../lib/estadisticas';
import { borrarVotosParada } from '../../../lib/votos';

export const maxDuration = 60;

// Mismo reparto del minuto que en /api/plan (ver allí)
const MS_IA = 52000;
const MS_TOTAL = 58000;
const MAX_RETOQUES = 40; // por conexión y cada 10 minutos
const VENTANA_S = 600;

export async function POST(request) {
  const inicio = Date.now();
  try {
    const body = await request.json().catch(() => null);
    const peticion = leerPeticionPlan(body);
    if (peticion.error) return NextResponse.json({ exito: false, mensaje: peticion.error }, { status: 400 });
    const { itinerarioActual, indice, planId } = body;
    const instruccion = String(body.instruccion ?? '').trim().slice(0, 300);
    const paradaAntigua = Array.isArray(itinerarioActual) && itinerarioActual.length <= 30 && Number.isInteger(indice) ? itinerarioActual[indice] : null;
    if (!instruccion || !paradaAntigua || typeof paradaAntigua !== 'object') {
      return NextResponse.json({ exito: false, mensaje: "No he entendido qué parada cambiar. Ábrela otra vez y dime qué prefieres." }, { status: 400 });
    }
    // Solo León capital y provincia, sin gastar IA en lo de fuera (ver lib/provincia.js)
    const fuera = fueraDeLeon({ lat: peticion.lat, lon: peticion.lon, texto: instruccion });
    if (fuera) return NextResponse.json({ exito: false, mensaje: fuera }, { status: 200 });
    if (!(await dentroDelLimite(request, 'retoque', MAX_RETOQUES, VENTANA_S))) {
      return NextResponse.json({ exito: false, mensaje: 'Has pedido muchos cambios seguidos 🦁 Espera unos minutos y vuelve a probar.' }, { status: 429 });
    }
    // Techo de gasto por día (RETOQUES_MAX_IP_DIA y RETOQUES_MAX_DIA en Vercel; 0 = sin tope)
    if (!(await dentroDelTopeDiario('retoque', Number(process.env.RETOQUES_MAX_IP_DIA ?? 6), request)) || !(await dentroDelTopeDiario('retoque', Number(process.env.RETOQUES_MAX_DIA ?? 15), null, false))) {
      return NextResponse.json({ exito: false, mensaje: 'Hoy se han hecho muchos cambios 🦁 Vuelve mañana y seguimos.' }, { status: 429 });
    }
    const { fecha, presupuestoMin, presupuestoMax, radio, lat, lon } = peticion;
    // Lo que llega del navegador entra en la petición a la IA: con textos enormes, cada retoque costaría más
    const recortar = (texto, largo = 120) => limpiarParaPrompt(texto, largo);
    const tituloAntiguo = recortar(paradaAntigua.titulo);
    const horaAntigua = recortar(paradaAntigua.hora, 20);

    const MAPS_KEY = process.env.GOOGLE_MAPS_API_KEY || process.env.GEMINI_API_KEY;
    const priceLevelObjetivo = presupuestoAPriceLevel(presupuestoMin, presupuestoMax);
    const nombreZona = await obtenerLocalidad(lat, lon, MAPS_KEY) || 'un punto de León';
    const sumaOtras = itinerarioActual.reduce((suma, p, i) => i === indice ? suma : suma + parsePrecio(p?.precio), 0);
    const presDisp = Math.max(Number(presupuestoMax) - sumaOtras, 3);
    const nombresYa = itinerarioActual.filter((p, i) => i !== indice && p?.titulo).map(p => recortar(p.titulo));
    // Modo ahorro (el de serie; PLANES_CON_GOOGLE=1 lo apaga): sin búsqueda en Google; la IA elige entre los locales comprobados del radio
    // y lo que conoce, y Google Places lo comprueba después igual que siempre
    const conGoogle = planesConGoogle();
    const sitios = conGoogle ? null : await sinRomper(sitiosComprobados(lat, lon, radio, 30), 'sitios comprobados');
    const bloqueSitios = conGoogle ? '' : sitiosParaPrompt((sitios || []).filter((x) => !nombresYa.includes(x.n) && x.n !== tituloAntiguo));

    const prompt = `
      Cazurronics Planner. Cambia la parada "${tituloAntiguo}" (${horaAntigua}).
      El usuario pide: ${textoParaPrompt(instruccion, 300)}.
      ${REGLA_DATOS}
      RESTRICCIONES: Solo provincia de León (España). Centro Lat ${lat}, Lon ${lon}. Radio: ${radio}km. Máx presupuesto: ${presDisp}€. Fecha: ${fecha}. NO repitas: ${nombresYa.join(', ')}.
      ${bloqueSitios}
      Si es un bar o restaurante y no conoces uno real con seguridad, no inventes el nombre: pon el tipo y el pueblo ("Bar en Boñar") y lo buscamos en Google Maps. No inventes especialidades ni historia.
      Devuelve SOLO un JSON así:
      "lugar": solo si es un evento o ruta: el local, plaza o recinto concreto donde es; si es un negocio normal, null.
      {"hora": "${horaAntigua}", "titulo": "Sitio nuevo", "descripcion": "...", "precio": "8€", "resenas": "4.5/5", "transporte": "...", "lat": 42.5, "lon": -5.5, "tipo": "${recortar(paradaAntigua.tipo, 30)}", "lugar": null, "telefono": "No", "web": "No", "horario": "12-23"}
    `;

    const { texto: textoIA } = await llamarIA(prompt, { sistema: REGLA_DATOS, para: 'usuario', tarea: 'retoques', temperatura: 0.3, google: conGoogle, json: !conGoogle, msMax: Math.min(50000, inicio + MS_IA - Date.now()) });
    const propuesta = extraerJSON(textoIA, '{');
    if (!propuesta || typeof propuesta.titulo !== 'string' || !propuesta.titulo.trim()) throw new SyntaxError('La IA no devolvió una parada');
    const { parada } = await enriquecerParada(propuesta, { fecha, lat, lon, radio, priceLevelObjetivo, nombreZona, mapsKey: MAPS_KEY, limite: inicio + MS_TOTAL });

    // Si Google ha cambiado el nombre inventado por el de un sitio que ya está en el plan, no vale
    if (!parada || !enProvinciaLeon(parada.lat, parada.lon) || nombresYa.includes(parada.titulo)) return NextResponse.json({ exito: false, mensaje: "No hay alternativas viables." }, { status: 200 });

    // NUEVO: identificador del lugar + actualizar el plan guardado (el enlace compartido ve el cambio)
    parada.lugarId = esNegocio(parada) ? claveLugar(parada) : null; // un evento no cuenta como local
    if (typeof planId === 'string' && /^[0-9a-zA-Z]{6,20}$/.test(planId)) {
      await sinRomper((async () => {
        const guardado = await leerJSON(`plan:${planId}`);
        // Solo si la parada que se cambia es la que hay guardada: con el enlace de otro no se reescribe su plan a ciegas
        if (guardado?.itinerario?.[indice] && guardado.itinerario[indice].titulo === paradaAntigua.titulo) {
          guardado.itinerario[indice] = parada;
          guardado.editado = Date.now();
          await guardarJSON(`plan:${planId}`, guardado, 120 * 24 * 3600);
          await borrarVotosParada(planId, indice);
        }
      })(), 'actualizar plan');
    }
    // Rankings y estadísticas en segundo plano: la respuesta no los espera
    if (!esPrueba(request)) enSegundoPlano(() => registrarApariciones([parada]), 'apariciones');
    enSegundoPlano(() => registrar('retoque'), 'estadísticas');

    return NextResponse.json({ exito: true, parada });
  } catch (error) {
    console.error('[retocar]', error?.message || error);
    return NextResponse.json({ exito: false, mensaje: mensajeParaUsuario(error) }, { status: 200 });
  }
}
