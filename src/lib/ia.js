// ============ QUÉ IA MONTA LOS PLANES ============
// Planes y retoques llaman aquí, no a un proveedor concreto.
//  · De serie: Gemini, como siempre (lib/gemini.js).
//  · IA_PLANES=claude en Vercel (y ANTHROPIC_API_KEY puesta): primero Claude (lib/claude.js) y, si falla (sin crédito,
//    clave mal, saturado, tarda), Gemini. Si fallan los dos, el plan sale sin IA (lib/planSinIA.js), como hasta ahora.
//  · Solo lo que NO busca en Google y es de la gente (para: "usuario"). El barrido, el Verificador, la Despensa y el jefe
//    siguen en Gemini.
//  · /api/panel/comparar puede forzar proveedor y modelo para una petición (conProveedorIA): así se mide Gemini contra
//    Claude sobre los mismos casos sin tocar Vercel. Forzado, no hay reserva: se mide ese modelo y no otro.
import { AsyncLocalStorage } from "node:async_hooks";
import { hayClaveClaude, llamarClaude, MODELOS_CLAUDE } from "./claude";
import { ErrorIA, llamarGemini } from "./gemini";

const forzado = new AsyncLocalStorage();

// { proveedor: "claude" | "gemini", modelo? } solo para lo que corra dentro de «trabajo»
export const conProveedorIA = (eleccion, trabajo) => forzado.run(eleccion || null, trabajo);

// Lo que llega de fuera (el cuerpo de /api/panel/comparar): solo proveedores y modelos de la lista
export function leerProveedor(ia, modelo) {
  if (ia === "gemini") return { proveedor: "gemini" };
  if (ia !== "claude") return null;
  return { proveedor: "claude", ...(MODELOS_CLAUDE.includes(modelo) ? { modelo } : {}) };
}

export const planesConClaude = () => /^claude$/i.test(String(process.env.IA_PLANES || "").trim()) && hayClaveClaude();

// Claude se queda como mucho con el 60 % del tiempo: si se cuelga, a Gemini aún le da tiempo a contestar
const PARTE_CLAUDE = 0.6;
const MS_MINIMO_CLAUDE = 8000;

export async function llamarIA(prompt, opciones = {}) {
  const { para = "usuario", google = true, msMax = 50000 } = opciones;
  const eleccion = forzado.getStore();
  const vale = para === "usuario" && !google; // Claude no hace la búsqueda en Google de Gemini
  if (eleccion?.proveedor === "claude") {
    if (!vale) throw Object.assign(new ErrorIA("Claude no busca en Google", 400), { fallos: ["claude: esta llamada necesita la búsqueda de Google"] });
    return llamarClaude(prompt, { ...opciones, modelo: eleccion.modelo });
  }
  if (eleccion?.proveedor === "gemini" || !vale || !planesConClaude() || msMax < MS_MINIMO_CLAUDE) return llamarGemini(prompt, opciones);
  const fin = Date.now() + msMax;
  try {
    return await llamarClaude(prompt, { ...opciones, msMax: Math.round(msMax * PARTE_CLAUDE) });
  } catch (e) {
    if (!(e instanceof ErrorIA)) throw e;
    if (e.tope) throw e; // el tope del día es el mismo para los dos
    console.warn("[ia] Claude falló, lo intenta Gemini:", (e.fallos || [e.message]).join(" | "));
    try {
      return await llamarGemini(prompt, { ...opciones, msMax: Math.max(1000, fin - Date.now()) });
    } catch (e2) {
      if (e2 instanceof ErrorIA) e2.fallos = [...(e.fallos || []), ...(e2.fallos || [])];
      throw e2;
    }
  }
}
