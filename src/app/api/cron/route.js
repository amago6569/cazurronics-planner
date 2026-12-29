import { NextResponse } from "next/server";
import vercel from "../../../../vercel.json";
import { rutasQueTocan } from "../../../lib/cronAgrupado";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// GET /api/cron (Authorization: Bearer CRON_SECRET) — solo para cuando la web NO está en Vercel.
// Una tarea programada del host lo llama cada 5 minutos ("*/5 * * * *") y desde aquí salen los crons de vercel.json
// que tocan en ese tramo, con la misma clave y el mismo «user-agent» que usa Vercel.
//  · ?probar=1 → dice qué lanzaría, sin lanzar nada
//  · ?solo=/api/captacion/aviso → lanza ahora ese cron (tiene que estar en vercel.json), toque o no
export async function GET(request) {
  const secreto = process.env.CRON_SECRET;
  if (!secreto || request.headers.get("authorization") !== `Bearer ${secreto}`) {
    return NextResponse.json({ exito: false, mensaje: "No autorizado" }, { status: 401 });
  }
  // En Vercel ya los lanza Vercel: si alguien llamara aquí, saldrían dos veces
  if (process.env.VERCEL) return NextResponse.json({ exito: false, mensaje: "En Vercel los crons van por vercel.json" }, { status: 409 });
  const params = new URL(request.url).searchParams;
  const solo = params.get("solo");
  if (solo && !vercel.crons.some((c) => c.path === solo)) return NextResponse.json({ exito: false, mensaje: "Esa ruta no está en vercel.json" }, { status: 400 });
  const rutas = solo ? [solo] : rutasQueTocan(vercel.crons, new Date());
  if (params.has("probar")) return NextResponse.json({ exito: true, probar: true, rutas });
  // Se llama a esta misma web por dentro, sin salir a internet
  const base = (process.env.CRON_BASE || `http://127.0.0.1:${process.env.PORT || 3000}`).replace(/\/$/, "");
  const hechas = await Promise.all(rutas.map(async (ruta) => {
    const inicio = Date.now();
    try {
      const res = await fetch(base + ruta, { headers: { Authorization: `Bearer ${secreto}`, "User-Agent": "vercel-cron/1.0 (agrupado)" }, cache: "no-store", signal: AbortSignal.timeout(280000) });
      return { ruta, estado: res.status, segundos: Math.round((Date.now() - inicio) / 1000) };
    } catch (e) {
      console.error("[cron]", ruta, e?.message || e);
      return { ruta, estado: 0, error: String(e?.message || e).slice(0, 120) };
    }
  }));
  return NextResponse.json({ exito: true, hechas });
}
