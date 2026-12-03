// npm test — La búsqueda de eventos del momento (5-22 s) ya no frena todos los planes: solo se espera entera si la
// persona pide un evento con nombre que la agenda guardada no trae (medida del 3-12-2026: 7 de 20 planes pasaban de 5 s).
import { beforeEach, describe, expect, it, vi } from "vitest";

const estado = { msBusqueda: 600, hallados: [], plan: [] };
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

vi.mock("../src/lib/gemini", async (original) => ({
  ...(await original()),
  llamarGemini: vi.fn(async () => ({ texto: JSON.stringify(estado.plan), dominios: new Set(), modelo: "prueba", uso: null, grounding: { chunks: [], supports: [] } })),
}));
vi.mock("../src/lib/planUtils", async (original) => ({
  ...(await original()),
  obtenerLocalidad: vi.fn(async () => "León"),
  obtenerPrevisionTiempo: vi.fn(async () => null),
  enriquecerParada: vi.fn(async (p) => ({ parada: { ...p, lat: p.lat ?? 42.5987, lon: p.lon ?? -5.5671, placeId: p.titulo } })),
}));
vi.mock("../src/lib/eventos", async (original) => ({
  ...(await original()),
  eventosDelDia: vi.fn(async () => [{ titulo: "Exposición de prueba", categoria: "exposicion", hora: "18:00", lugar: "Sala X", fuente: "https://ejemplo.es/e", fecha: "2027-03-06", lat: 42.598, lon: -5.567 }]),
  barridoAMedida: vi.fn(async () => { await espera(estado.msBusqueda); return estado.hallados; }),
}));
vi.mock("../src/lib/lugares", async (original) => ({
  ...(await original()),
  preferenciasComunidad: vi.fn(async () => null),
  sitiosComprobados: vi.fn(async () => [{ n: "Café El Roble", t: "cafeteria", la: 42.599, lo: -5.567, p: "5€", v: 8, g: 1 }]),
}));

const PETICION = { fecha: "2027-03-06", presupuestoMin: 0, presupuestoMax: 60, radio: 3, lat: 42.5987, lon: -5.5671 };
const CAFE = { hora: "17:00", titulo: "Café El Roble", descripcion: "Un café a cubierto", precio: "5€", lat: 42.599, lon: -5.567, tipo: "cafeteria" };

beforeEach(() => {
  process.env.PLANES_MS_BUSCAR = "40";
  Object.assign(estado, { msBusqueda: 600, hallados: [], plan: [CAFE] });
});

describe("cuándo hay que esperar a la búsqueda", () => {
  it("solo si pide un evento con nombre que la agenda guardada no trae", async () => {
    const { hayQueEsperarBusqueda } = await import("../src/lib/montarPlan");
    const agenda = [{ titulo: "Concierto de Los Cazurros", categoria: "concierto" }, { titulo: "Feria del libro", categoria: "feria" }];
    expect(hayQueEsperarBusqueda("Algo a cubierto, que va a llover", [])).toBe(false);
    expect(hayQueEsperarBusqueda("¿Qué hay hoy?", [])).toBe(false);
    expect(hayQueEsperarBusqueda("Una ruta de senderismo", [])).toBe(false);
    expect(hayQueEsperarBusqueda("Ver un partido de baloncesto", agenda)).toBe(true);
    expect(hayQueEsperarBusqueda("Cenar y luego un concierto", agenda)).toBe(false);
    expect(hayQueEsperarBusqueda("Cenar y luego unos conciertos", [])).toBe(true);
    expect(hayQueEsperarBusqueda("una charla y la feria", agenda)).toBe(true); // falta la charla
  });
});

describe("el plan y la búsqueda del momento", () => {
  it("un pedido abierto no la espera: sale con la agenda guardada y avisa de que queda pendiente", async () => {
    const { montarPlan } = await import("../src/lib/montarPlan");
    const { barridoAMedida } = await import("../src/lib/eventos");
    barridoAMedida.mockClear();
    const t0 = Date.now();
    const r = await montarPlan({ ...PETICION, apetece: "Algo a cubierto, que va a llover" }, { inicio: t0 });
    expect(r.exito).toBe(true);
    expect(r.busquedaPendiente).toBe(true);
    expect(Date.now() - t0).toBeLessThan(500);
    expect(barridoAMedida).toHaveBeenCalledTimes(1); // la búsqueda se lanza igual: sirve al siguiente
  });
  it("si llega a tiempo (está en caché), el plan es definitivo", async () => {
    estado.msBusqueda = 0;
    const { montarPlan } = await import("../src/lib/montarPlan");
    const r = await montarPlan({ ...PETICION, apetece: "Algo a cubierto, que va a llover" }, { inicio: Date.now() });
    expect(r.exito).toBe(true);
    expect(r.busquedaPendiente).toBeUndefined();
  });
  it("un partido que no está en la agenda sí la espera", async () => {
    estado.hallados = [{ titulo: "Baloncesto: León - Zamora", categoria: "deporte", hora: "19:00", lugar: "Palacio de Deportes", fuente: "https://ejemplo.es/b", fecha: "2027-03-06", lat: 42.598, lon: -5.567 }];
    estado.plan = [{ hora: "19:00", titulo: "Baloncesto: León - Zamora", descripcion: "Partido", precio: "10€", lat: 42.598, lon: -5.567, tipo: "deporte", fuente: "https://ejemplo.es/b" }];
    const { montarPlan } = await import("../src/lib/montarPlan");
    const t0 = Date.now();
    const r = await montarPlan({ ...PETICION, apetece: "Ver un partido de baloncesto" }, { inicio: t0 });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(550);
    expect(r.exito).toBe(true);
    expect(r.busquedaPendiente).toBeUndefined();
    expect(r.plan.map((p) => p.titulo)).toEqual(["Baloncesto: León - Zamora"]);
  });
  it("si sin ella el plan sale vacío, se espera y se monta otra vez con lo encontrado", async () => {
    const hallado = { titulo: "Visita a la cueva", categoria: "evento", hora: "12:00", lugar: "Cueva", fuente: "https://ejemplo.es/v", fecha: "2027-03-06", lat: 42.598, lon: -5.567 };
    estado.hallados = [hallado];
    const { llamarGemini } = await import("../src/lib/gemini");
    const { barridoAMedida } = await import("../src/lib/eventos");
    barridoAMedida.mockClear();
    llamarGemini.mockClear();
    llamarGemini.mockImplementationOnce(async () => ({ texto: "[]", dominios: new Set(), modelo: "prueba", uso: null, grounding: { chunks: [], supports: [] } }));
    estado.plan = [{ hora: "12:00", titulo: "Visita a la cueva", descripcion: "x", precio: "0€", lat: 42.598, lon: -5.567, tipo: "evento", fuente: "https://ejemplo.es/v" }];
    const { montarPlan } = await import("../src/lib/montarPlan");
    const r = await montarPlan({ ...PETICION, apetece: "Algo distinto que hacer" }, { inicio: Date.now() });
    expect(r.exito).toBe(true);
    expect(r.plan.map((p) => p.titulo)).toEqual(["Visita a la cueva"]);
    expect(r.busquedaPendiente).toBeUndefined();
    expect(barridoAMedida).toHaveBeenCalledTimes(1); // una sola búsqueda para los dos intentos
    expect(llamarGemini).toHaveBeenCalledTimes(2);
  });
  it("solo comer no lanza la búsqueda", async () => {
    const { montarPlan } = await import("../src/lib/montarPlan");
    const { barridoAMedida } = await import("../src/lib/eventos");
    barridoAMedida.mockClear();
    estado.plan = [{ ...CAFE, titulo: "Restaurante El Roble", tipo: "restaurante", hora: "21:00" }];
    const r = await montarPlan({ ...PETICION, apetece: "Cenar cecina" }, { inicio: Date.now() });
    expect(barridoAMedida).not.toHaveBeenCalled();
    expect(r.busquedaPendiente).toBeUndefined();
  });
});

describe("conPlazo", () => {
  it("devuelve lo que llega a tiempo y undefined si no", async () => {
    const { conPlazo } = await import("../src/lib/montarPlan");
    expect(await conPlazo(Promise.resolve([1]), 50)).toEqual([1]);
    expect(await conPlazo(espera(200).then(() => [1]), 20)).toBeUndefined();
  });
});
