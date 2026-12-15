// npm test — Claude como segunda IA de los planes: interruptor, reserva en Gemini, gasto y precios
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { precioDe } from "../src/lib/preciosIA";

const CLAUDE_OK = { id: "msg_1", type: "message", role: "assistant", model: "claude-haiku-5-5", stop_reason: "end_turn", content: [{ type: "thinking", thinking: "" }, { type: "text", text: '[{"titulo":"Bar"}]' }], usage: { input_tokens: 7000, output_tokens: 3000 } };
const GEMINI_OK = { candidates: [{ content: { parts: [{ text: '[{"titulo":"Bar de Gemini"}]' }] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10 } };
const json = (cuerpo, status = 200) => new Response(JSON.stringify(cuerpo), { status, headers: { "content-type": "application/json" } });

describe("precios de Claude", () => {
  it("cada modelo paga lo suyo y uno desconocido paga como el más caro", () => {
    expect(precioDe("claude-haiku-5-5")).toMatchObject({ entrada: 0.1, salida: 0.5 });
    expect(precioDe("claude-haiku-5-5", new Date(), 150000)).toMatchObject({ entrada: 0.5, salida: 2.5 });
    expect(precioDe("claude-sonnet-5-5")).toMatchObject({ entrada: 2, salida: 10 });
    expect(precioDe("claude-opus-5-5")).toMatchObject({ entrada: 4, salida: 20 });
    expect(precioDe("claude-fable-5-2")).toMatchObject({ entrada: 8, salida: 40 });
    expect(precioDe("claude-lo-que-venga")).toMatchObject({ entrada: 8, salida: 40 });
    // y Gemini sigue igual
    expect(precioDe("gemini-2.5-flash")).toMatchObject({ entrada: 0.3, salida: 2.5 });
  });
});

describe("llamarIA", () => {
  let original, llamadas, ia, claude, responder;
  beforeEach(async () => {
    vi.resetModules();
    globalThis.__cazurroMem?.kv.clear(); globalThis.__cazurroMem?.caduca.clear(); globalThis.__cazurroRecuerdo?.clear();
    vi.stubEnv("KV_REST_API_URL", ""); vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
    vi.stubEnv("GEMINI_API_KEY", "g"); vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-prueba"); vi.stubEnv("IA_PLANES", "");
    vi.stubEnv("CLAUDE_MODELO_PLANES", ""); vi.stubEnv("CLAUDE_ESFUERZO", "");
    original = globalThis.fetch;
    llamadas = [];
    responder = { claude: () => json(CLAUDE_OK), gemini: () => json(GEMINI_OK) };
    globalThis.fetch = async (url, opciones) => {
      const u = String(url?.url || url);
      const quien = u.includes("anthropic.com") ? "claude" : "gemini";
      const cuerpo = opciones?.body ? JSON.parse(opciones.body) : await url.clone?.().json?.().catch(() => null);
      llamadas.push({ quien, url: u, cuerpo });
      return responder[quien]();
    };
    ia = await import("../src/lib/ia");
    claude = await import("../src/lib/claude");
  });
  afterEach(() => { globalThis.fetch = original; vi.unstubAllEnvs(); });
  const OPC = { para: "usuario", tarea: "planes", google: false, json: true, sistema: "regla", msMax: 30000 };

  it("de serie sigue en Gemini aunque haya clave de Claude", async () => {
    const r = await ia.llamarIA("hola", OPC);
    expect(r.modelo).toBe("gemini-2.5-flash");
    expect(llamadas.map((l) => l.quien)).toEqual(["gemini"]);
  });

  it("con IA_PLANES=claude va a Claude (Haiku 5.5, esfuerzo bajo, sin temperatura) y apunta el coste", async () => {
    vi.stubEnv("IA_PLANES", "claude");
    const r = await ia.llamarIA("hola", { ...OPC, temperatura: 0.2 });
    expect(llamadas.map((l) => l.quien)).toEqual(["claude"]);
    const c = llamadas[0].cuerpo;
    expect(c).toMatchObject({ model: "claude-haiku-5-5", system: "regla", output_config: { effort: "low" }, messages: [{ role: "user", content: "hola" }] });
    expect(c.temperature).toBeUndefined();
    expect(c.thinking).toEqual({ type: "disabled" }); // sin pensar: tarda un tercio
    expect(r.texto).toBe('[{"titulo":"Bar"}]');
    expect(r.uso).toMatchObject({ modelo: "claude-haiku-5-5", entrada: 7000, salida: 3000, consultas: 0 });
    expect(r.uso.dolares).toBeCloseTo((7000 * 0.1 + 3000 * 0.5) / 1e6, 5);
  });

  it("pensar: apagado en Haiku y Sonnet, tal cual en Opus y Fable, y CLAUDE_PENSAR=1 lo enciende", async () => {
    const { pensamientoClaude } = await import("../src/lib/claude");
    expect(pensamientoClaude("claude-haiku-5-5")).toEqual({ type: "disabled" });
    expect(pensamientoClaude("claude-sonnet-5-5")).toEqual({ type: "between_tools" });
    expect(pensamientoClaude("claude-opus-5-5")).toBeNull();
    expect(pensamientoClaude("claude-fable-5-2")).toBeNull();
    vi.stubEnv("CLAUDE_PENSAR", "1");
    expect(pensamientoClaude("claude-haiku-5-5")).toBeNull();
  });

  it("IA_PLANES=claude sin clave no llama a Claude", async () => {
    vi.stubEnv("IA_PLANES", "claude"); vi.stubEnv("ANTHROPIC_API_KEY", "");
    await ia.llamarIA("hola", OPC);
    expect(llamadas.map((l) => l.quien)).toEqual(["gemini"]);
  });

  it("lo que busca en Google y lo que no es de la gente (barrido, jefe) no pasa por Claude", async () => {
    vi.stubEnv("IA_PLANES", "claude");
    await ia.llamarIA("hola", { ...OPC, google: true, json: false });
    await ia.llamarIA("hola", { ...OPC, para: "asesor" });
    expect(llamadas.map((l) => l.quien)).toEqual(["gemini", "gemini"]);
  });

  it.each([
    ["sin crédito (402)", () => json({ type: "error", error: { type: "billing_error", message: "sin crédito" } }, 402)],
    ["clave mal (401)", () => json({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }, 401)],
    ["saturado (529)", () => json({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }, 529)],
    ["se niega a contestar", () => json({ ...CLAUDE_OK, stop_reason: "refusal", content: [] })],
    ["respuesta cortada", () => json({ ...CLAUDE_OK, stop_reason: "max_tokens" })],
  ])("si Claude falla (%s), lo monta Gemini", async (_nombre, fallo) => {
    vi.stubEnv("IA_PLANES", "claude");
    responder.claude = fallo;
    const r = await ia.llamarIA("hola", OPC);
    expect(llamadas.map((l) => l.quien)).toEqual(["claude", "gemini"]);
    expect(r.modelo).toBe("gemini-2.5-flash");
  });

  it("si fallan los dos sale un ErrorIA con los dos motivos (y el plan va sin IA)", async () => {
    vi.stubEnv("IA_PLANES", "claude");
    responder.claude = () => json({ type: "error", error: { type: "billing_error", message: "sin crédito" } }, 402);
    responder.gemini = () => json({ error: { message: "Your prepayment credits are depleted" } }, 402);
    const { ErrorIA } = await import("../src/lib/gemini");
    const e = await ia.llamarIA("hola", OPC).catch((x) => x);
    expect(e).toBeInstanceOf(ErrorIA);
    expect(e.fallos.join(" | ")).toMatch(/claude-haiku-5-5: 402/);
    expect(e.fallos.join(" | ")).toMatch(/gemini-2\.5-flash: 402/);
  });

  it("pasado el tope de gasto del día no se llama a nadie", async () => {
    vi.stubEnv("IA_PLANES", "claude"); vi.stubEnv("GASTO_IA_MAX_DIA", "0.0001");
    const almacen = await import("../src/lib/almacen");
    const { hoyEnLeon } = await import("../src/lib/estadisticas");
    await almacen.comando(["SET", `ia:dia:${hoyEnLeon()}`, "500000"]);
    const e = await ia.llamarIA("hola", OPC).catch((x) => x);
    expect(e.tope).toBe(true);
    expect(llamadas).toEqual([]);
  });

  it("las pruebas pueden forzar proveedor y modelo, y forzado no hay reserva", async () => {
    expect(ia.leerProveedor("claude", "claude-sonnet-5-5")).toEqual({ proveedor: "claude", modelo: "claude-sonnet-5-5" });
    expect(ia.leerProveedor("claude", "gpt-9")).toEqual({ proveedor: "claude" });
    expect(ia.leerProveedor("gemini")).toEqual({ proveedor: "gemini" });
    expect(ia.leerProveedor("otra")).toBeNull();
    const r = await ia.conProveedorIA({ proveedor: "claude", modelo: "claude-sonnet-5-5" }, () => ia.llamarIA("hola", OPC));
    expect(r.modelo).toBe("claude-sonnet-5-5");
    expect(llamadas[0].cuerpo.model).toBe("claude-sonnet-5-5");
    responder.claude = () => json({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }, 529);
    await expect(ia.conProveedorIA({ proveedor: "claude" }, () => ia.llamarIA("hola", OPC))).rejects.toMatchObject({ estado: 529 });
    expect(llamadas.filter((l) => l.quien === "gemini")).toEqual([]);
    // y con IA_PLANES=claude se puede medir Gemini a secas
    vi.stubEnv("IA_PLANES", "claude");
    responder.claude = () => json(CLAUDE_OK);
    await ia.conProveedorIA({ proveedor: "gemini" }, () => ia.llamarIA("hola", OPC));
    expect(llamadas.at(-1).quien).toBe("gemini");
  });

  it("solo se piden modelos de la lista", () => {
    expect(claude.modeloClaude("claude-opus-5-5")).toBe("claude-opus-5-5");
    expect(claude.modeloClaude("claude-3-opus")).toBe("claude-haiku-5-5");
    vi.stubEnv("CLAUDE_MODELO_PLANES", "claude-sonnet-5-5");
    expect(claude.modeloClaude()).toBe("claude-sonnet-5-5");
  });
});
