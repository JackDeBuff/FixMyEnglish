import { Container } from "@cloudflare/containers";

interface Env {
  FIXMYENGLISH: DurableObjectNamespace<FixMyEnglishContainer>;
  // The live demo talks to one provider only: Cloudflare Workers AI.
  // (The app itself still defaults to the Duke AI Gateway when run locally.)
  GATEWAY_BASE_URL: string;
  MODEL_NAME: string;
  LLM_EXTRA_BODY?: string;
  DAILY_CAP?: string;
  // Workers AI API token. The secret keeps its old name from when Workers AI
  // was the fallback behind Duke.
  FALLBACK_API_KEY: string;
}

export class FixMyEnglishContainer extends Container<Env> {
  defaultPort = 7860;
  sleepAfter = "15m";
  enableInternet = true; // outbound calls to the LLM provider
  envVars = Object.fromEntries(
    Object.entries({
      // the app reads its primary provider's key from this variable name
      DUKE_AI_GATEWAY_KEY: this.env.FALLBACK_API_KEY,
      GATEWAY_BASE_URL: this.env.GATEWAY_BASE_URL,
      MODEL_NAME: this.env.MODEL_NAME,
      LLM_EXTRA_BODY: this.env.LLM_EXTRA_BODY,
      DAILY_CAP: this.env.DAILY_CAP,
    }).filter(([, v]) => v !== undefined),
  ) as Record<string, string>;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    // one shared instance: the app's in-memory rate limiter stays global
    const container = env.FIXMYENGLISH.getByName("main");
    await container.startAndWaitForPorts();

    // the app rate-limits on x-forwarded-for; give it the real client IP
    const headers = new Headers(request.headers);
    const ip = request.headers.get("CF-Connecting-IP");
    if (ip) headers.set("X-Forwarded-For", ip);

    return container.fetch(new Request(request, { headers }));
  },
};
