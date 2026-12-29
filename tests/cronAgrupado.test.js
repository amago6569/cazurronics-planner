import { describe, expect, it } from "vitest";
import vercel from "../vercel.json";
import { rutasQueTocan, toca } from "../src/lib/cronAgrupado";

const utc = (t) => new Date(`${t}Z`);

describe("crons agrupados (fuera de Vercel)", () => {
  it("entiende los horarios de vercel.json", () => {
    expect(toca("15 2 * * *", utc("2026-12-30T02:15:00"))).toBe(true);
    expect(toca("15 2 * * *", utc("2026-12-30T02:16:00"))).toBe(false);
    expect(toca("30 0 * * 0,3", utc("2026-12-30T00:30:00"))).toBe(true); // miércoles
    expect(toca("30 0 * * 0,3", utc("2026-12-31T00:30:00"))).toBe(false); // jueves
    expect(toca("0 8 * * 4", utc("2026-12-31T08:00:00"))).toBe(true);
    expect(toca("*/5 * * * *", utc("2026-12-31T08:35:00"))).toBe(true);
  });

  it("aunque la llamada llegue tarde, saca lo de su tramo de 5 minutos", () => {
    const crons = [{ path: "/a", schedule: "45 8 * * *" }, { path: "/b", schedule: "50 8 * * *" }];
    expect(rutasQueTocan(crons, utc("2026-12-30T08:45:07"))).toEqual(["/a"]);
    expect(rutasQueTocan(crons, utc("2026-12-30T08:49:59"))).toEqual(["/a"]);
    expect(rutasQueTocan(crons, utc("2026-12-30T08:50:00"))).toEqual(["/b"]);
  });

  it("en una semana, llamando cada 5 minutos, cada cron sale las mismas veces que en Vercel", () => {
    const veces = Object.fromEntries(vercel.crons.map((c) => [c.path + "|" + c.schedule, 0]));
    const agrupado = {};
    const inicio = utc("2027-01-04T00:00:00").getTime(); // lunes
    for (let m = 0; m < 7 * 24 * 60; m++) {
      const d = new Date(inicio + m * 60000);
      for (const c of vercel.crons) if (toca(c.schedule, d)) veces[c.path + "|" + c.schedule]++;
      if (m % 5 === 0) for (const r of rutasQueTocan(vercel.crons, new Date(d.getTime() + 3000))) agrupado[r] = (agrupado[r] || 0) + 1;
    }
    const porRuta = {};
    for (const [k, n] of Object.entries(veces)) { const r = k.split("|")[0]; porRuta[r] = (porRuta[r] || 0) + n; }
    expect(agrupado).toEqual(porRuta);
    expect(Object.values(porRuta).every((n) => n > 0)).toBe(true);
  });
});
