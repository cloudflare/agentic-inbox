import { assertSafeProviderUrl } from "./safe-url";
import type { ProviderKind } from "./types";

function normalizeDiscoveredModelId(modelId: string, baseUrl: string): string {
  const hostname = new URL(baseUrl).hostname.toLowerCase();
  if (hostname === "generativelanguage.googleapis.com") {
    return modelId.replace(/^models\//, "");
  }
  return modelId;
}

async function fetchGeminiModels(apiKey: string): Promise<string[]> {
  // Gemini's native Models API uses x-goog-api-key. The OpenAI-compatible
  // Chat Completions API still uses Authorization: Bearer in registry.ts.
  // Keeping discovery on the native endpoint avoids 401s returned by some
  // Gemini API keys on the compatibility-layer /models route.
  let pageToken: string | undefined;
  const ids: string[] = [];
  for (let page = 0; page < 5; page++) {
    const endpoint = new URL("https://generativelanguage.googleapis.com/v1beta/models");
    endpoint.searchParams.set("pageSize", "100");
    if (pageToken) endpoint.searchParams.set("pageToken", pageToken);
    const response = await fetch(endpoint, {
      headers: { "x-goog-api-key": apiKey },
      redirect: "manual",
    });
    if (!response.ok) throw new Error(`Gemini model discovery failed (${response.status})`);
    const body = await response.json() as {
      models?: Array<{ name?: unknown; supportedGenerationMethods?: unknown }>;
      nextPageToken?: unknown;
    };
    for (const model of body.models ?? []) {
      if (typeof model.name !== "string") continue;
      const methods = model.supportedGenerationMethods;
      if (Array.isArray(methods) && !methods.includes("generateContent")) continue;
      ids.push(normalizeDiscoveredModelId(model.name, "https://generativelanguage.googleapis.com"));
      if (ids.length >= 500) break;
    }
    if (ids.length >= 500 || typeof body.nextPageToken !== "string" || !body.nextPageToken) break;
    pageToken = body.nextPageToken;
  }
  return [...new Set(ids)].slice(0, 500);
}

export async function fetchProviderModels(input: { baseUrl: string; kind: ProviderKind; apiKey: string }): Promise<string[]> {
  const base=assertSafeProviderUrl(input.baseUrl);
  if (base.hostname.toLowerCase() === "generativelanguage.googleapis.com") {
    return fetchGeminiModels(input.apiKey);
  }
  const basePath=base.toString().endsWith("/")?base.toString():base.toString()+"/";
  const endpoint=new URL("models",basePath);
  const headers:Record<string,string> = input.kind==="anthropic"
    ? {"x-api-key":input.apiKey,"anthropic-version":"2023-06-01"}
    : {Authorization:`Bearer ${input.apiKey}`};
  const response=await fetch(endpoint,{headers,redirect:"manual"});
  if(!response.ok) throw new Error(`Provider model discovery failed (${response.status})`);
  const body=await response.json() as {data?:Array<{id?:unknown}>;models?:Array<{name?:unknown;id?:unknown}>};
  const ids=(body.data??body.models??[]).map((x)=>{
    if ("id" in x && typeof x.id === "string") return x.id;
    if ("name" in x && typeof x.name === "string") return x.name;
    return "";
  }).filter(Boolean).map((id)=>normalizeDiscoveredModelId(id,input.baseUrl));
  return [...new Set(ids)].slice(0,500);
}
