// npm test — R9 de PLANES.md: como mucho 15 min andando (1,2 km) entre paradas seguidas. Medida del 3-12-2026: 3 de 20
// planes tenían un tramo de 1,4-1,6 km («Parque navideño» en la Plaza de Toros y luego comer a 1,4 km).
import { describe, expect, it, vi } from "vitest";
import { acercarParadas, KM_ANDANDO, quitarSitioDeSuEvento } from "../src/lib/montarPlan";
import { haversineKm } from "../src/lib/planUtils";

// Sitios reales de León, por coordenadas
const TOROS = { lat: 42.5905, lon: -5.5745 };
const HUMEDO = { lat: 42.5975, lon: -5.5672 }; // a ~1 km de la Plaza de Toros
const LEJOS = { lat: 42.6050, lon: -5.5850 }; // a ~1,8 km
const BOTINES = { lat: 42.5984, lon: -5.5705 };
const MUSAC = { lat: 42.6075, lon: -5.5850 };

const contexto = () => ({ radio: 10, lat: 42.5987, lon: -5.5671, limite: Date.now() + 30000 });
const enriquecer = vi.fn(async (p) => ({ parada: { ...p, placeId: `g-${p.titulo}` } }));
const catalogo = [
  { n: "Mesón de Lejos", t: "restaurante", la: LEJOS.lat, lo: LEJOS.lon, p: "20€", v: 9, g: 2 },
  { n: "Casa Cerca", t: "restaurante", la: TOROS.lat + 0.002, lo: TOROS.lon, p: "18€", v: 8, g: 1 },
  { n: "Bar Cerca", t: "bar", la: TOROS.lat + 0.001, lo: TOROS.lon, p: "8€", v: 8, g: 1 },
];
const buscar = vi.fn(async () => catalogo);
const tramos = (ruta) => ruta.slice(1).map((p, i) => haversineKm(ruta[i].lat, ruta[i].lon, p.lat, p.lon));

describe("acercarParadas", () => {
  it("el restaurante lejos del evento se cambia por uno comprobado a menos de 15 min, a la misma hora", async () => {
    const ruta = [
      { titulo: "Parque navideño", tipo: "evento", hora: "11:00", precio: "Gratis", ...TOROS },
      { titulo: "La Casa del Lejos", tipo: "restaurante", hora: "14:00", precio: "25€", placeId: "x", ...LEJOS },
    ];
    await acercarParadas(ruta, "Un plan con niños pequeños por la mañana y comer", { contexto: contexto(), presupuestoMax: 60 }, { buscar, enriquecer });
    expect(ruta.map((p) => [p.titulo, p.hora])).toEqual([["Parque navideño", "11:00"], ["Casa Cerca", "14:00"]]);
    expect(Math.max(...tramos(ruta))).toBeLessThanOrEqual(KM_ANDANDO);
    expect(ruta[1].transporte).toMatch(/min andando/);
  });
  it("si pidió una cocina concreta no se cambia el restaurante", async () => {
    const ruta = [
      { titulo: "Parque navideño", tipo: "evento", hora: "11:00", ...TOROS },
      { titulo: "La Casa del Cocido", tipo: "restaurante", hora: "14:00", precio: "25€", ...LEJOS },
    ];
    await acercarParadas(ruta, "ver el parque navideño y comer cocido", { contexto: contexto() }, { buscar, enriquecer });
    expect(ruta[1].titulo).toBe("La Casa del Cocido");
  });
  it("si el de cerca está cerrado o no hay ninguno, el plan se queda como estaba", async () => {
    const ruta = [
      { titulo: "Parque navideño", tipo: "evento", hora: "11:00", ...TOROS },
      { titulo: "La Casa del Lejos", tipo: "restaurante", hora: "14:00", precio: "25€", ...LEJOS },
    ];
    await acercarParadas(ruta, "un plan y comer", { contexto: contexto() }, { buscar, enriquecer: async () => ({ parada: null, cerrado: true }) });
    expect(ruta[1].titulo).toBe("La Casa del Lejos");
    await acercarParadas(ruta, "un plan y comer", { contexto: contexto() }, { buscar: async () => [], enriquecer });
    expect(ruta[1].titulo).toBe("La Casa del Lejos");
  });
  it("no mete un sitio más caro si se sale del presupuesto", async () => {
    const ruta = [
      { titulo: "Parque navideño", tipo: "evento", hora: "11:00", precio: "Gratis", ...TOROS },
      { titulo: "Menú de Lejos", tipo: "restaurante", hora: "14:00", precio: "10€", ...LEJOS },
    ];
    await acercarParadas(ruta, "un plan y comer", { contexto: contexto(), presupuestoMax: 12 }, { buscar, enriquecer });
    expect(ruta[1].titulo).toBe("Menú de Lejos");
  });
  it("con tres paradas, sale la que obliga a andar más de 15 min", async () => {
    const ruta = [
      { titulo: "Museo Casa Botines Gaudí", tipo: "museo", hora: "10:00", ...BOTINES },
      { titulo: "Exposición en el centro", tipo: "exposicion", hora: "12:00", ...HUMEDO },
      { titulo: "MUSAC", tipo: "museo", hora: "17:00", ...MUSAC },
    ];
    await acercarParadas(ruta, "Ver museos y algo de cultura", { contexto: contexto() }, { buscar, enriquecer });
    expect(ruta.map((p) => p.titulo)).toEqual(["Museo Casa Botines Gaudí", "Exposición en el centro"]);
  });
  it("nunca quita lo que pidió con nombre, ni toca un plan de dos paradas fijas, ni «4 bares», ni un plan de coche", async () => {
    const fiesta = [
      { titulo: "Concierto", tipo: "concierto", hora: "20:00", ...HUMEDO },
      { titulo: "Mesón", tipo: "restaurante", hora: "21:30", ...HUMEDO },
      { titulo: "Discoteca Lejos", tipo: "discoteca", hora: "23:30", ...MUSAC },
    ];
    await acercarParadas(fiesta, "un concierto, cenar y salir de fiesta", { contexto: contexto() }, { buscar, enriquecer });
    expect(fiesta).toHaveLength(3);
    const dos = [{ titulo: "Botines", tipo: "museo", hora: "10:00", ...BOTINES }, { titulo: "MUSAC", tipo: "museo", hora: "12:00", ...MUSAC }];
    await acercarParadas(dos, "museos", { contexto: contexto() }, { buscar, enriquecer });
    expect(dos).toHaveLength(2);
    const tres = [...dos, { titulo: "Otro", tipo: "museo", hora: "13:00", ...MUSAC }];
    await acercarParadas(tres, "3 museos", { contexto: contexto(), pedido: { n: 3, tipo: "museo" } }, { buscar, enriquecer });
    expect(tres).toHaveLength(3);
    const coche = [...tres];
    await acercarParadas(coche, "pasar el día", { contexto: { ...contexto(), radio: 20 } }, { buscar, enriquecer });
    expect(coche).toHaveLength(3);
  });
  it("si quitar una no basta, se queda el tramo más largo que se anda entero", async () => {
    const ruta = [
      { titulo: "Catedral de León", tipo: "monumento", hora: "10:00", ...HUMEDO },
      { titulo: "MUSAC", tipo: "museo", hora: "17:00", ...MUSAC },
      { titulo: "Taller en el MUSAC", tipo: "evento", hora: "18:00", ...MUSAC },
    ];
    await acercarParadas(ruta, "Algo que hacer sin gastar nada", { contexto: contexto() }, { buscar, enriquecer });
    expect(ruta.map((p) => p.titulo)).toEqual(["MUSAC", "Taller en el MUSAC"]);
  });
});

describe("quitarSitioDeSuEvento", () => {
  it("el museo y su exposición del día: se queda la exposición; dos eventos en el mismo recinto, los dos", () => {
    const museo = { titulo: "MUSAC", tipo: "museo", placeId: "m" };
    const expo = { titulo: "¿No hay nada como el hogar?", tipo: "exposicion", placeId: "m", fuente: "https://musac.es/x" };
    const otra = { titulo: "Concierto en el MUSAC", tipo: "concierto", placeId: "m", fuente: "https://musac.es/y" };
    expect(quitarSitioDeSuEvento([museo, expo]).map((p) => p.titulo)).toEqual(["¿No hay nada como el hogar?"]);
    expect(quitarSitioDeSuEvento([expo, otra])).toHaveLength(2);
    expect(quitarSitioDeSuEvento([museo, { titulo: "Bar", tipo: "bar", placeId: "b" }])).toHaveLength(2);
  });
});
