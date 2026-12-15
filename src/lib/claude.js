// ============ LLAMADAS A CLAUDE (API de Anthropic) ============
// Segundo proveedor de IA para los planes y los retoques. Devuelve lo mismo que llamarGemini ({ texto, dominios, modelo,
// uso, grounding }) para que quien llama no note la diferencia. Quién decide si se usa: lib/ia.js.
//  · Solo vale para lo que NO busca en Google (planes y retoques en modo ahorro). El barrido y el Verificador siguen en
//    Gemini 2.x: allí las búsquedas son gratis y en Claude cuestan 10 $ cada 1.000.
//  · El gasto se apunta en el mismo contador y pasa por el mismo tope del día (lib/topeGasto.js).
//  · Clave: ANTHROPIC_API_KEY en Vercel. Sin clave no se llama nunca.
import Anthropic from "@anthropic-ai/sdk";
import { enSegundoPlano } from "./almacen";
import { registrarErrorIA, registrarGastoIA } from "./estadisticas";
import { ErrorIA } from "./gemini";
import { esGastoDePruebas } from "./modoPruebas";
import { precioDe } from "./preciosIA";
import { dentroDelGastoDelDia } from "./topeGasto";

// Los únicos modelos que se pueden pedir (también desde /api/panel/comparar). Precios en lib/preciosIA.js
export const MODELOS_CLAUDE = ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5", "claude-fable-5-2"];
// De serie el Haiku 5.5: ~0,002 $ por plan, cabe de sobra en el tope de 0,40 € al día. CLAUDE_MODELO_PLANES en Vercel lo cambia
// (el Sonnet 5.5 sale a ~0,04 $ por plan: con 40 planes al día se pasa del tope; hay que subirlo antes).
export const MODELO_CLAUDE_DE_SERIE = "claude-haiku-5-5";
export function modeloClaude(pedido) {
  const m = String(pedido || process.env.CLAUDE_MODELO_PLANES || "").trim();
  return MODELOS_CLAUDE.includes(m) ? m : MODELO_CLAUDE_DE_SERIE;
}
// Cuánto piensa antes de contestar (se cobra como salida). «low» basta para elegir entre sitios ya comprobados y tarda menos
const ESFUERZOS = ["low", "medium", "high"];
const esfuerzo = () => {
  const e = String(process.env.CLAUDE_ESFUERZO || "low").trim().toLowerCase();
  return ESFUERZOS.includes(e) ? e : "low";
};
// Pensar antes de contestar triplicaba la salida y el tiempo (medido el 15-12-2026: Haiku 11,4 s de media frente a 3,8 s
// de Gemini). Elegir entre sitios ya comprobados no lo necesita, así que de serie va apagado donde el modelo lo permite:
// Haiku 5.5 admite «disabled» y Sonnet 5.5 «between_tools»; Opus y Fable piensan siempre. CLAUDE_PENSAR=1 lo vuelve a encender.
export function pensamientoClaude(modelo) {
  if (/^(1|si|sí|true)$/i.test(String(process.env.CLAUDE_PENSAR || "").trim())) return null;
  if (/^claude-haiku-5-5/.test(modelo)) return { type: "disabled" };
  if (/^claude-sonnet-5-5/.test(modelo)) return { type: "between_tools" };
  return null;
}
const MAX_SALIDA = 12000; // el plan (~2.500 tokens) más lo que piense; si se corta, el JSON sale a medias y el plan va sin IA

export const hayClaveClaude = () => Boolean(String(process.env.ANTHROPIC_API_KEY || "").trim());

// Tokens y coste de una respuesta de Claude. El pensamiento ya viene dentro de output_tokens.
// Lo leído de caché se cobra más barato; aquí se cuenta todo a precio normal: el contador nunca se queda corto.
export function medirUsoClaude(modelo, usage, ahora = new Date()) {
  const u = usage || {};
  const entrada = (Number(u.input_tokens) || 0) + (Number(u.cache_creation_input_tokens) || 0) + (Number(u.cache_read_input_tokens) || 0);
  const salida = Number(u.output_tokens) || 0;
  const precio = precioDe(modelo, ahora, entrada);
  const dolares = (entrada * precio.entrada + salida * precio.salida) / 1e6;
  return { modelo, entrada, salida, herramienta: 0, consultas: 0, peticionGratis: 0, precioPeticion: 0, dolares: Math.round(dolares * 100000) / 100000 };
}

// Mismas opciones que llamarGemini. «temperatura» y «json» no se mandan: los modelos nuevos de Claude no admiten
// temperatura y el JSON se pide en el propio texto (extraerJSON lo saca igual).
export async function llamarClaude(prompt, { para = "usuario", tarea = para, msMax = 30000, maxSalida, sistema, modelo: pedido } = {}) {
  if (!hayClaveClaude()) throw Object.assign(new ErrorIA("Claude sin clave", 401), { fallos: ["claude: falta ANTHROPIC_API_KEY"] });
  if (!(await dentroDelGastoDelDia(para))) {
    throw Object.assign(new ErrorIA("Tope de gasto del día", 402), { tope: true, fallos: [`${para}: tope de gasto del día`] });
  }
  const modelo = modeloClaude(pedido);
  const fallar = (texto, estado) => {
    console.error("[claude]", texto);
    return Object.assign(new ErrorIA(`Claude ${estado}`, estado), { fallos: [texto] });
  };
  const pensar = pensamientoClaude(modelo);
  let respuesta;
  try {
    // Sin reintentos del SDK: el minuto de Vercel no da para repetir, y detrás está Gemini (lib/ia.js)
    const cliente = new Anthropic({ maxRetries: 0, timeout: Math.max(1000, msMax) });
    respuesta = await cliente.messages.create({
      model: modelo,
      max_tokens: maxSalida || MAX_SALIDA,
      ...(sistema ? { system: sistema } : {}),
      ...(pensar ? { thinking: pensar } : {}),
      output_config: { effort: esfuerzo() },
      messages: [{ role: "user", content: prompt }],
    });
  } catch (e) {
    if (e instanceof Anthropic.APIConnectionTimeoutError) throw fallar(`${modelo}: tardó demasiado`, 504);
    if (e instanceof Anthropic.APIError && e.status) {
      enSegundoPlano(() => registrarErrorIA(e.status), "errores-ia");
      throw fallar(`${modelo}: ${e.status} ${String(e.message || "").slice(0, 160)}`, e.status);
    }
    throw fallar(`${modelo}: ${e?.message || e}`, 502);
  }
  const uso = medirUsoClaude(modelo, respuesta.usage);
  const prueba = esGastoDePruebas();
  enSegundoPlano(() => registrarGastoIA(tarea, uso, { prueba }), "gasto-ia"); // se cobra aunque la respuesta no valga
  console.log(`[claude-uso] ${tarea} ${modelo} entrada=${uso.entrada} salida=${uso.salida} ~${uso.dolares}$`);
  // «refusal»: el modelo se negó a contestar. «max_tokens»: se cortó a medias. En los dos casos, lo intenta Gemini
  if (respuesta.stop_reason === "refusal") throw fallar(`${modelo}: se negó a contestar (${respuesta.stop_details?.category || "sin motivo"})`, 502);
  if (respuesta.stop_reason === "max_tokens") throw fallar(`${modelo}: respuesta cortada a medias`, 502);
  const texto = respuesta.content.filter((b) => b.type === "text").map((b) => b.text).join("\n");
  if (!texto.trim()) throw fallar(`${modelo}: respuesta vacía (${respuesta.stop_reason || "?"})`, 502);
  return { texto, dominios: new Set(), modelo, uso, grounding: { chunks: [], supports: [] } };
}
