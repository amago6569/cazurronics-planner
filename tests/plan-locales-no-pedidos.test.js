// npm test — R10 de PLANES.md: si pide la agenda o un evento, el plan no se rellena con bares ni restaurantes.
// Medida del 3-12-2026: «¿Qué hay hoy?» salió con un restaurante y «Ir a las fiestas de San Froilán» con un bar.
import { describe, expect, it } from "vitest";
import { quitarLocalesNoPedidos } from "../src/lib/montarPlan";

const FIESTA = { titulo: "Fiestas en el Húmedo", tipo: "fiesta" };
const EXPO = { titulo: "Exposición", tipo: "exposicion" };
const BAR = { titulo: "Tabierna Los Cazurros", tipo: "bar" };
const RESTAURANTE = { titulo: "Bodega Regia", tipo: "restaurante" };
const titulos = (paradas, apetece) => quitarLocalesNoPedidos(paradas, apetece).map((p) => p.titulo);

describe("quitarLocalesNoPedidos", () => {
  it("los dos casos medidos: fuera el bar y el restaurante", () => {
    expect(titulos([FIESTA, BAR], "Ir a las fiestas de San Froilán")).toEqual(["Fiestas en el Húmedo"]);
    expect(titulos([RESTAURANTE, EXPO, FIESTA], "¿Qué hay hoy?")).toEqual(["Exposición", "Fiestas en el Húmedo"]);
    expect(titulos([{ titulo: "Embalse del Porma", tipo: "ruta" }, RESTAURANTE], "Una ruta de senderismo")).toEqual(["Embalse del Porma"]);
    expect(titulos([BAR, BAR, RESTAURANTE].map((p, i) => ({ ...p, titulo: `${p.titulo} ${i}` })), "una ruta de tapas")).toHaveLength(3);
    expect(titulos([{ titulo: "Las Médulas", tipo: "parque" }, RESTAURANTE], "una ruta por Las Médulas y comer por allí")).toHaveLength(2);
  });
  it("si pide comer, beber o tomar algo, se quedan", () => {
    for (const frase of ["Cenar y luego un concierto", "un concierto y tomar algo", "qué hay hoy para comer", "una charla y unas cañas", "salir de fiesta", "un concierto y luego salir"]) {
      expect(titulos([EXPO, BAR, RESTAURANTE], frase), frase).toHaveLength(3);
    }
  });
  it("un plan abierto o sin evento no se toca", () => {
    for (const frase of ["sorpréndeme", "pasar el día en León", "un plan con concierto", "Ver museos y algo de cultura", "Algo a cubierto, que va a llover"]) {
      expect(titulos([EXPO, BAR], frase), frase).toHaveLength(2);
    }
  });
  it("nunca deja el plan vacío ni toca una sola parada", () => {
    expect(titulos([BAR, RESTAURANTE], "un concierto")).toHaveLength(2);
    expect(titulos([BAR], "un concierto")).toHaveLength(1);
  });
});
