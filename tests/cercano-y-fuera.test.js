// npm test — Eventos de fuera de León y el aviso de "lo más cercano"
import { describe, expect, it } from "vitest";
import { esDeOtroLeon, eventoDeFuera } from "../src/lib/provincia";
import { webDeAqui } from "../src/lib/fiables";
import { avisoCercano } from "../src/lib/montarPlan";

describe("eventoDeFuera", () => {
  it("aparta León de México y lo que el enlace sitúa fuera", () => {
    expect(eventoDeFuera({ titulo: "Festival del Globo 2026", fuente: "https://www.eticket.mx/eventos/leon" })).toBe(true);
    expect(eventoDeFuera({ titulo: "Calle 24", fuente: "https://www.elsoldemexico.com.mx/gto/cartelera-leon" })).toBe(true);
    expect(eventoDeFuera({ titulo: "IV 10K Ciudad de Mérida", fuente: "https://www.deporticket.com/eventos/iv-10k-ciudad-de-merida" })).toBe(true);
    expect(eventoDeFuera({ titulo: "San Martín", fuente: "https://www.defiestas.com/fiesta/san-martin-2026-la-zarza-valladolid/" })).toBe(true);
  });
  it("deja lo de León, aunque nombre otro país o ciudad", () => {
    expect(eventoDeFuera({ titulo: "La guitarra en el Perú del S. XVIII y XIX", fuente: "https://www.teatrobergidum.es/programacion/" })).toBe(false);
    expect(eventoDeFuera({ titulo: "Cultural Leonesa vs Real Madrid Castilla", fuente: "https://www.culturalleonesa.com/partido" })).toBe(false);
    expect(eventoDeFuera({ titulo: "VIII Cross Popular de Sariegos", localidad: "Sariegos", fuente: "https://www.deportistas.es/eventos/listado" })).toBe(false);
    expect(eventoDeFuera({ titulo: "Sin enlace" })).toBe(false);
  });
});

describe("avisoCercano", () => {
  const base = { apetece: "un trail", radio: 15, lat: 42.5987, lon: -5.5671 };
  it("dice a cuántos km está lo más cercano", () => {
    expect(avisoCercano({ ...base, plan: [{ lat: 42.9, lon: -5.54 }] })).toBe("En 15 km a la redonda no hay nada de «un trail». Lo más cercano es esto, a 34 km.");
  });
  it("dice claro cuando es solo lo más parecido", () => {
    expect(avisoCercano({ ...base, apetece: "clases de kintsugi", plan: [{ lat: 42.6, lon: -5.56, parecido: true }] })).toBe("No hemos encontrado «clases de kintsugi». Lo más parecido que hay es esto.");
  });
  it("si está dentro de la zona no habla de distancia", () => {
    expect(avisoCercano({ ...base, plan: [{ lat: 42.6, lon: -5.56 }] })).toBe("Ese día no hay «un trail» tal cual. Lo más cercano es esto.");
  });
});

// 3-12-2026: a Alejandro le salió un plan de León (Guanajuato). Estos son los que había ese día en la agenda del 5-12
describe("los otros León (México, Nicaragua, República Dominicana)", () => {
  const colados = [
    { titulo: "This is Michael - Lenny Jay", lugar: "Domo de la Feria, León, Guanajuato", localidad: "León", fuente: "https://planomato.com/eventos/leon/diciembre-2026" },
    { titulo: "Tributo This Is Michael", lugar: "Domo de la Feria", localidad: "León", fuente: "https://www.ferialeon.com/calendario-eventos/noviembre-2026/" },
    { titulo: "Los Fibos en SONOPIC 2026", lugar: "Feria Estatal De León", localidad: "León", fuente: "https://planomato.com/eventos/leon/diciembre-2026" },
    { titulo: "Magical Fest On Ice León", lugar: "Estacionamiento Plaza Mayor", localidad: "León", fuente: "https://www.vamos.com/evento/magical-fest-on-ice-leon-5-dic" },
    { titulo: "Samson et Dalila", lugar: "Auditorio Mateo Herrera", localidad: "León", fuente: "https://www.planomato.com/eventos/diciembre-2026-leon" },
    { titulo: "Enero del Moral - Me quedo sin ti", lugar: "Foro Paruno", localidad: "León", fuente: "https://www.planomato.com/eventos/diciembre-2026-leon" },
    { titulo: "Concierto de Despedida a lo Grande en León", lugar: "Teatro Fray Pedro de Gante", localidad: "León", fuente: "https://www.vamos.com/evento/concierto-de-despedida-a-lo-grande-en-leon-5-dic" },
    { titulo: "Entre Copas y Vinos 2026", lugar: "Hotel Hilton Garden Inn León Poliforum", localidad: "León", fuente: "https://www.contrapuntonews.com/entre-copas-y-vinos-2026-llegara-a-leon/" },
    { titulo: "La invención de una isla. Cinco siglos de cartografía de La Hispaniola", lugar: "Centro León (Mediateca)", localidad: "León", fuente: "https://vigilanteinformativo.com/centro-leon-inaugurara-cuatro-exposiciones/" },
    { titulo: "Friordano", lugar: "Centro León (Patio Interior)", localidad: "León", fuente: "https://vigilanteinformativo.com/centro-leon-inaugurara-cuatro-exposiciones/" },
    { titulo: "Identidades, memoria y patrimonio, segunda etapa", lugar: "Museo de las Identidades Leonesas", localidad: "León", fuente: "https://www.planomato.com/eventos/identidades-2026/" },
  ];
  it("todos fuera", () => {
    for (const e of colados) expect(eventoDeFuera(e), e.titulo).toBe(true);
  });
  it("los de León de verdad se quedan", () => {
    const buenos = [
      { titulo: "La semilla", lugar: "Teatro San Francisco", localidad: "León", fuente: "https://www.teatrosanfrancisco.es/eventos/la-semilla/" },
      { titulo: "Festival MonteLeón 2026", lugar: "Auditorio Ciudad de León", localidad: "León", fuente: "https://www.ctickets.es/eventos/musica/auditorio-ciudad-de-leon-leon-05-12-2026" },
      { titulo: "Expositivos 26", lugar: "El Palacín", localidad: "León", fuente: "https://www.ileon.com/cultura-ocio/agenda-cultural-leon/" },
      { titulo: "Exposición en el Centro Leonés de Arte", lugar: "Centro Leonés de Arte", localidad: "León", fuente: "https://www.dipuleon.es/agenda" },
      { titulo: "Cultural Leonesa vs Racing Club Ferrol", lugar: "Estadio Reino de León", localidad: "León", fuente: "https://www.culturalydeportivaleonesa.es/partidos-primer-equipo" },
      { titulo: "Mercado Semanal", lugar: "Plaza Mayor", localidad: "Villasabariego", fuente: "https://www.ayuntamientovillasabariego.es/agenda/mercado-semanal/" },
      { titulo: "Parque navideño en Plaza de Toros de León", lugar: "Plaza de Toros", localidad: "León", fuente: "https://www.leonoticias.com/parque-navideno" },
    ];
    for (const e of buenos) { expect(eventoDeFuera(e), e.titulo).toBe(false); expect(esDeOtroLeon(e), e.titulo).toBe(false); }
  });
  it("webDeAqui: oficial, española o con León en el dominio; nunca la feria de León (Guanajuato)", () => {
    expect(webDeAqui("https://www.teatrosanfrancisco.es/eventos/la-semilla/")).toBe(true);
    expect(webDeAqui("https://www.ileon.com/agenda")).toBe(true);
    expect(webDeAqui("https://www.vamos.com/evento/x")).toBe(false);
    expect(webDeAqui("https://www.ferialeon.com/calendario")).toBe(false);
    expect(webDeAqui("")).toBe(false);
  });
});
