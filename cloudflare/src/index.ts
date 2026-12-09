// FixMyEnglish live site: a plain Cloudflare Worker (no container, no Docker).
// Static UI comes from ../app/static; this file is the whole backend.
import { DurableObject } from "cloudflare:workers";
import data from "./modes.json";

interface Env {
  ASSETS: Fetcher;
  AI: Ai;
  LIMITER: DurableObjectNamespace<Limiter>;
  ANTHROPIC_API_KEY?: string; // secret; without it only Workers AI is used
  CLAUDE_MODEL: string;
  BACKUP_MODEL: string;
  RATE_LIMIT_PER_MIN: string;
  DAILY_CAP: string;
}

type Mode = { id: string; label: string; blurb: string; style_card: string };
type Fix = { text: string; why: string };
const MODES = new Map<string, Mode>((data.modes as Mode[]).map((m) => [m.id, m]));
const MAX_INPUT_CHARS = 1000;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

function systemPrompt(modeId: string, customStyle: string): string {
  const card =
    modeId === "custom"
      ? "Target style, described by the user in their own words:\n" +
        `"${customStyle}"\n` +
        "- Follow that description as the register. Infer sensible conventions " +
        "(punctuation, formality, vocabulary) from it.\n" +
        "- If the description conflicts with correcting a genuine error, fix the " +
        "error in a way that still matches the described style."
      : MODES.get(modeId)!.style_card;
  // the template was written for Python's str.format: {{ }} are literal braces
  return data.system_prompt
    .replace("{style_card}", () => card)
    .replaceAll("{{", "{")
    .replaceAll("}}", "}");
}

function parseResults(raw: string): Fix[] {
  let text = raw.trim();
  if (text.startsWith("```")) text = text.replace(/^```(?:json)?\s*|\s*```$/g, "");
  let parsed: { results?: { text?: unknown; why?: unknown }[] };
  try {
    parsed = JSON.parse(text);
  } catch {
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) throw new Error("model returned no JSON");
    parsed = JSON.parse(match[0]);
  }
  const results = (parsed.results ?? [])
    .filter((r) => r && r.text)
    .map((r) => ({ text: String(r.text), why: String(r.why ?? "") }));
  if (!results.length) throw new Error("model returned empty results");
  return results.slice(0, 3);
}

async function askClaude(env: Env, system: string, user: string): Promise<Fix[]> {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": env.ANTHROPIC_API_KEY!,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: env.CLAUDE_MODEL,
      max_tokens: 1500,
      system,
      messages: [{ role: "user", content: user }],
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`Claude ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const body = (await res.json()) as { content: { type: string; text?: string }[] };
  return parseResults(body.content.filter((b) => b.type === "text").map((b) => b.text).join(""));
}

async function askWorkersAI(env: Env, system: string, user: string): Promise<Fix[]> {
  const out = (await env.AI.run(env.BACKUP_MODEL as any, {
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    max_tokens: 1500,
    reasoning_effort: "low", // without it a fix takes ~30s of thinking
  } as any)) as any;
  const content = out?.response ?? out?.choices?.[0]?.message?.content;
  if (typeof content !== "string") throw new Error("Workers AI returned no text");
  return parseResults(content);
}

async function handleFix(request: Request, env: Env): Promise<Response> {
  let body: any;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid request." }, 400);
  }
  const text = typeof body?.text === "string" ? body.text : "";
  const mode = typeof body?.mode === "string" ? body.mode : "";
  const customStyle = typeof body?.custom_style === "string" ? body.custom_style.trim() : "";
  const context = typeof body?.context === "string" ? body.context.trim() : "";
  if (!text || text.length > MAX_INPUT_CHARS)
    return json({ error: `Text must be 1 to ${MAX_INPUT_CHARS} characters.` }, 400);
  if (customStyle.length > 120 || context.length > 200)
    return json({ error: "Style or context is too long." }, 400);
  if (!MODES.has(mode)) return json({ error: "Unknown mode." }, 400);
  if (mode === "custom" && !customStyle)
    return json({ error: "Describe your custom style first." }, 400);

  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  const refusal = await env.LIMITER.getByName("main").check(
    ip,
    Number(env.RATE_LIMIT_PER_MIN),
    Number(env.DAILY_CAP),
  );
  if (refusal) return json({ error: refusal }, 429);

  const system = systemPrompt(mode, customStyle);
  let user = `Text to fix:\n${text}`;
  if (context) user = `Context (who/what this is for): ${context}\n\n${user}`;

  // Claude first when a key is set; Workers AI answers if Claude fails or is absent.
  if (env.ANTHROPIC_API_KEY) {
    try {
      return json({ results: await askClaude(env, system, user), provider: "claude" });
    } catch (e) {
      console.warn(`claude failed (${env.CLAUDE_MODEL}): ${e}`);
    }
  }
  try {
    return json({ results: await askWorkersAI(env, system, user), provider: "workers-ai" });
  } catch (e) {
    console.error(`workers-ai failed (${env.BACKUP_MODEL}): ${e}`);
    return json({ error: "The model call failed — please try again in a moment." }, 502);
  }
}

/** Abuse protection for a public site on a metered key: per-IP sliding window
 *  (in memory) plus a global rolling-24h cap (persisted). */
export class Limiter extends DurableObject<Env> {
  private perIp = new Map<string, number[]>();

  async check(ip: string, perMinute: number, dailyCap: number): Promise<string | null> {
    const now = Date.now();
    const day = ((await this.ctx.storage.get<number[]>("day")) ?? []).filter(
      (t) => now - t < 86_400_000,
    );
    if (day.length >= dailyCap)
      return "FixMyEnglish has hit its daily usage cap. Please come back tomorrow!";
    const recent = (this.perIp.get(ip) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= perMinute)
      return `Whoa, slow down — you can fix up to ${perMinute} texts per minute. Give it a few seconds.`;
    recent.push(now);
    this.perIp.set(ip, recent);
    if (this.perIp.size > 10_000) this.perIp.clear();
    day.push(now);
    await this.ctx.storage.put("day", day);
    return null;
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/modes" && request.method === "GET")
      return json([...MODES.values()].map(({ id, label, blurb }) => ({ id, label, blurb })));
    if (pathname === "/api/fix" && request.method === "POST") return handleFix(request, env);
    return env.ASSETS.fetch(request);
  },
};
