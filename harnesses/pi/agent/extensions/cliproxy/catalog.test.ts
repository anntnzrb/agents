import { expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ExtensionAPI, ExtensionContext, ProviderConfig, ProviderModelConfig } from "@earendil-works/pi-coding-agent";

type RefreshContext = Parameters<NonNullable<ProviderConfig["refreshModels"]>>[0];
type ChatModel = Extract<ProviderModelConfig, { type?: "chat" }>;

const context = (allowNetwork: boolean): RefreshContext =>
  ({ allowNetwork, signal: new AbortController().signal, publish: async () => true }) as unknown as RefreshContext;

// Each Pi process loads the extension once; a query string gives every load a fresh module.
async function loadProvider(
  process: string,
  handlers = new Map<string, (event: unknown, ctx: ExtensionContext) => void>(),
): Promise<ProviderConfig> {
  const { default: cliproxy } = await import(`./index.ts?process=${process}`);
  let config!: ProviderConfig;
  await cliproxy({
    registerProvider: (_name: string, value: ProviderConfig) => { config = value; },
    on: (name: string, handler: (event: unknown, ctx: ExtensionContext) => void) => {
      handlers.set(name, handler);
      return () => {};
    },
  } as unknown as ExtensionAPI);
  return config;
}

interface Gateway {
  models: unknown[];
  /** Gemini-format rows: `{ name, inputTokenLimit?, outputTokenLimit? }`. */
  limits: unknown[];
  /** Codex-catalog rows: `{ slug, supported_reasoning_levels }`. */
  efforts: unknown[];
  catalog: unknown;
  up: boolean;
  status: number;
  requests: number;
}

async function withGateway(
  run: (gateway: Gateway, cacheFile: string) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "cliproxy-catalog-"));
  const previousCacheHome = process.env.XDG_CACHE_HOME;
  const previousOffline = process.env.PI_OFFLINE;
  process.env.XDG_CACHE_HOME = directory;
  delete process.env.PI_OFFLINE;
  const gateway: Gateway = { models: [], limits: [], efforts: [], catalog: {}, up: true, status: 200, requests: 0 };
  const network = spyOn(globalThis as { fetch: (url: URL | RequestInfo) => Promise<Response> }, "fetch").mockImplementation(async (url) => {
    const href = String(url);
    if (href === "https://models.dev/api.json") return Response.json(gateway.catalog);
    const listing = !href.endsWith("/v1beta/models") && !href.includes("/models?client_version=");
    if (listing) gateway.requests++;
    if (!gateway.up) throw new Error("gateway unreachable");
    if (href.endsWith("/v1beta/models")) return Response.json({ models: gateway.limits }, { status: gateway.status });
    if (href.includes("/models?client_version=")) return Response.json({ models: gateway.efforts }, { status: gateway.status });
    expect(href.endsWith("/models")).toBe(true);
    return Response.json({ data: gateway.models }, { status: gateway.status });
  });
  try {
    await run(gateway, join(directory, "agents", "cliproxy-models.json"));
  } finally {
    network.mockRestore();
    if (previousCacheHome === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = previousCacheHome;
    if (previousOffline === undefined) delete process.env.PI_OFFLINE;
    else process.env.PI_OFFLINE = previousOffline;
    await rm(directory, { recursive: true, force: true });
  }
}

const ids = (models: readonly ProviderModelConfig[]): string[] => models.map((model) => model.id);

test("first registration discovers the gateway models when the cache is missing or expired", async () => {
  await withGateway(async (gateway, cacheFile) => {
    gateway.models = [{ id: "pool/vendor/alpha" }];
    const first = await loadProvider("missing-cache");
    expect(ids(first.models ?? [])).toEqual(["pool/vendor/alpha"]);
    expect(gateway.requests).toBe(1);

    const cache = JSON.parse(await readFile(cacheFile, "utf8"));
    await writeFile(cacheFile, JSON.stringify({ ...cache, fetchedAt: Date.now() - 8 * 24 * 60 * 60 * 1000 }));
    gateway.models = [{ id: "pool/vendor/beta" }];
    const second = await loadProvider("expired-cache");
    expect(ids(second.models ?? [])).toEqual(["pool/vendor/beta"]);
    expect(gateway.requests).toBe(2);
  });
});

test("cold startup falls back when the gateway is unreachable and skips requests offline", async () => {
  await withGateway(async (gateway) => {
    gateway.up = false;
    const unavailable = await loadProvider("cold-unreachable");
    expect(ids(unavailable.models ?? [])).toEqual(["devin/swe-2"]);
    expect(gateway.requests).toBe(1);

    process.env.PI_OFFLINE = "1";
    const offline = await loadProvider("cold-offline");
    expect(ids(offline.models ?? [])).toEqual(["devin/swe-2"]);
    expect(gateway.requests).toBe(1);
  });
});

test("Pi owns an atomic catalog cache and example-xhigh maps to example", async () => {
  await withGateway(async (gateway, cacheFile) => {
    const directory = dirname(cacheFile);
    await mkdir(directory, { recursive: true });
    const shared = join(directory, "models-dev.json");
    const owned = join(directory, "models-dev-pi.json");
    await writeFile(shared, "untouched");
    await writeFile(owned, "{}");
    const inode = (await stat(owned)).ino;
    gateway.models = [{ id: "example" }];
    gateway.catalog = { vendor: { models: { "example-xhigh": { limit: { context: 123456 } } } } };
    const models = await (await loadProvider("private-cache")).refreshModels!(context(true)) as ChatModel[];
    expect(models.find((model) => model.id === "example")?.contextWindow).toBe(123456);
    expect(await readFile(shared, "utf8")).toBe("untouched");
    expect((await stat(owned)).ino).not.toBe(inode);
    expect(JSON.parse(await readFile(owned, "utf8")).stripped.example.limit.context).toBe(123456);
    expect((await readdir(directory)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });
});

test("a new process lists the cached catalog in Pi's cache-only phase, before any request", async () => {
  await withGateway(async (gateway, cacheFile) => {
    gateway.models = [{ id: "pool/vendor/alpha" }, { id: "pool/vendor/beta" }];
    process.env.PI_OFFLINE = "1";
    const first = await loadProvider("cache-first");
    const offline = ids(await first.refreshModels!(context(false)));
    expect(offline).not.toContain("pool/vendor/alpha");
    expect(offline).toContain("devin/swe-2");
    expect(gateway.requests).toBe(0);
    delete process.env.PI_OFFLINE;
    expect(ids(await first.refreshModels!(context(true)))).toEqual(
      expect.arrayContaining(["pool/vendor/alpha", "pool/vendor/beta"]),
    );
    expect(JSON.parse(await readFile(cacheFile, "utf8")).models.map((model: { id: string }) => model.id)).toEqual(
      ["pool/vendor/alpha", "pool/vendor/beta"],
    );

    gateway.requests = 0;
    const second = await loadProvider("cache-second");
    // Registration carries the cache: Pi rebuilds providers from their registered models when
    // RPC mode starts, so a catalog only published by a refresh disappears until the next one.
    expect(ids(second.models ?? [])).toEqual(expect.arrayContaining(["pool/vendor/alpha", "pool/vendor/beta"]));
    expect(ids(await second.refreshModels!(context(false)))).toEqual(
      expect.arrayContaining(["pool/vendor/alpha", "pool/vendor/beta"]),
    );
    expect(gateway.requests).toBe(0);
  });
});

test("an unreachable gateway keeps the cached catalog", async () => {
  await withGateway(async (gateway) => {
    gateway.models = [{ id: "pool/vendor/alpha" }];
    await (await loadProvider("outage-first")).refreshModels!(context(true));
    gateway.up = false;
    const next = await loadProvider("outage-second");
    expect(ids(await next.refreshModels!(context(true)))).toContain("pool/vendor/alpha");
  });
});

test("startup rejects catalogs from another endpoint, expired catalogs, and malformed models", async () => {
  await withGateway(async (gateway, cacheFile) => {
    gateway.models = [{ id: "pool/vendor/alpha" }];
    await (await loadProvider("validation-first")).refreshModels!(context(true));
    const cache = JSON.parse(await readFile(cacheFile, "utf8"));
    gateway.up = false;
    for (const [label, invalid] of [
      ["endpoint", { ...cache, baseUrl: "http://another-gateway/v1" }],
      ["expired", { ...cache, fetchedAt: Date.now() - 8 * 24 * 60 * 60 * 1000 }],
      ["malformed", { ...cache, models: [null] }],
      ["input", { ...cache, models: [{ ...cache.models[0], input: null }] }],
      ["cost", { ...cache, models: [{ ...cache.models[0], cost: {} }] }],
      ["foreign-api", { ...cache, models: [{ ...cache.models[0], api: "google-generative-ai" }] }],
    ] as const) {
      await writeFile(cacheFile, JSON.stringify(invalid));
      const next = await loadProvider(`invalid-${label}`);
      expect(ids(next.models ?? [])).not.toContain("pool/vendor/alpha");
      expect(ids(await next.refreshModels!(context(false)))).not.toContain("pool/vendor/alpha");
    }
  });
});

test("a model missing from one listing stays available until it misses three in a row", async () => {
  await withGateway(async (gateway) => {
    const provider = await loadProvider("flap");
    gateway.models = [{ id: "pool/vendor/alpha" }, { id: "pool/vendor/flaky" }];
    await provider.refreshModels!(context(true));
    gateway.models = [{ id: "pool/vendor/alpha" }];
    expect(ids(await provider.refreshModels!(context(true)))).toContain("pool/vendor/flaky");
    expect(ids(await provider.refreshModels!(context(true)))).toContain("pool/vendor/flaky");
    expect(ids(await provider.refreshModels!(context(true)))).not.toContain("pool/vendor/flaky");
  });
});

test("brief-gap retention survives a restart without resetting the missing-listing count", async () => {
  await withGateway(async (gateway) => {
    gateway.models = [{ id: "pool/vendor/alpha" }, { id: "pool/vendor/flaky" }];
    const first = await loadProvider("restart-flap-first");
    await first.refreshModels!(context(true));
    gateway.models = [{ id: "pool/vendor/alpha" }];
    await first.refreshModels!(context(true));
    const second = await loadProvider("restart-flap-second");
    expect(ids(second.models ?? [])).toContain("pool/vendor/flaky");
    expect(ids(await second.refreshModels!(context(true)))).toContain("pool/vendor/flaky");
    expect(ids(await second.refreshModels!(context(true)))).not.toContain("pool/vendor/flaky");
  });
});

test("HTTP failures neither reset missing-model counts nor rewrite the persisted catalog", async () => {
  await withGateway(async (gateway, cacheFile) => {
    gateway.models = [{ id: "pool/vendor/alpha" }, { id: "pool/vendor/flaky" }];
    const provider = await loadProvider("http-failure");
    await provider.refreshModels!(context(true));
    gateway.models = [{ id: "pool/vendor/alpha" }];
    await provider.refreshModels!(context(true));
    const before = await readFile(cacheFile, "utf8");
    gateway.status = 503;
    expect(ids(await provider.refreshModels!(context(true)))).toContain("pool/vendor/flaky");
    expect(await readFile(cacheFile, "utf8")).toBe(before);
    gateway.status = 200;
    expect(ids(await provider.refreshModels!(context(true)))).toContain("pool/vendor/flaky");
    expect(ids(await provider.refreshModels!(context(true)))).not.toContain("pool/vendor/flaky");
  });
});

test("cached fallback models still warn when offline", async () => {
  await withGateway(async (gateway) => {
    gateway.models = [{ id: "pool/vendor/bare" }];
    await (await loadProvider("cached-warning-first")).refreshModels!(context(true));
    const handlers = new Map<string, (event: unknown, ctx: ExtensionContext) => void>();
    await loadProvider("cached-warning-second", handlers);
    const warnings: string[] = [];
    handlers.get("session_start")!({}, {
      hasUI: true,
      model: { id: "pool/vendor/bare", provider: "cliproxy" },
      ui: { notify: (message: string) => warnings.push(message) },
    } as unknown as ExtensionContext);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("fallback");
  });
});

test("gateway limits win over the metadata catalog, which fills only what the gateway omits", async () => {
  await withGateway(async (gateway) => {
    gateway.catalog = { vendor: { models: {
      known: { limit: { context: 1000000, output: 128000 } },
      partial: { limit: { context: 400000, output: 32000 } },
    } } };
    gateway.models = [{ id: "pool/vendor/known" }, { id: "partial" }, { id: "pool/vendor/bare" }];
    gateway.limits = [
      { name: "models/pool/vendor/known", inputTokenLimit: 262144, outputTokenLimit: 64000 },
      { name: "models/partial", inputTokenLimit: 200000 },
      { name: "models/pool/vendor/bare" },
    ];
    const models = (await (await loadProvider("limits")).refreshModels!(context(true))) as ChatModel[];
    const byId = new Map(models.map((model) => [model.id, model]));
    expect(byId.get("pool/vendor/known")).toMatchObject({ contextWindow: 262144, maxTokens: 64000 });
    expect(byId.get("partial")).toMatchObject({ contextWindow: 200000, maxTokens: 32000 });
    expect(byId.get("pool/vendor/bare")).toMatchObject({ contextWindow: 128000, maxTokens: 16384 });
  });
});

test("the gateway's accepted effort levels decide the thinking levels pi offers", async () => {
  await withGateway(async (gateway) => {
    const levels = (...efforts: string[]) => efforts.map((effort) => ({ effort, description: effort }));
    // claude-opus-5-5 ships in pi's catalog with max; the gateway's narrower list still wins
    // because the gateway rejects every level it does not list.
    gateway.catalog = { vendor: { models: { catalogued: { reasoning_options: [{ type: "effort", values: ["low", "high"] }] } } } };
    gateway.models = [
      { id: "devin/swe-2-1" }, { id: "opencode-zen/claude-opus-5-5" }, { id: "devin/glm-5-2" },
      { id: "plain" }, { id: "catalogued" }, { id: "unlisted" },
    ];
    gateway.efforts = [
      { slug: "devin/swe-2-1", supported_reasoning_levels: levels("low", "medium", "high", "xhigh", "max", "ultra", "persistent") },
      { slug: "opencode-zen/claude-opus-5-5", supported_reasoning_levels: levels("low", "medium", "high") },
      { slug: "devin/glm-5-2", supported_reasoning_levels: levels("none", "max") },
      { slug: "plain", supported_reasoning_levels: [] },
    ];
    const models = (await (await loadProvider("efforts")).refreshModels!(context(true))) as ChatModel[];
    const byId = new Map(models.map((model) => [model.id, model]));
    expect(byId.get("devin/swe-2-1")?.thinkingLevelMap).toEqual({
      off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max",
    });
    expect(byId.get("opencode-zen/claude-opus-5-5")?.thinkingLevelMap).toMatchObject({ high: "high", xhigh: null, max: null });
    expect(byId.get("devin/glm-5-2")?.thinkingLevelMap).toMatchObject({ off: "none", high: null, max: "max" });
    expect(byId.get("plain")).toMatchObject({ reasoning: false, thinkingLevelMap: undefined });
    // Without a gateway list the metadata catalog still supplies levels.
    expect(byId.get("catalogued")?.thinkingLevelMap).toMatchObject({ low: "low", medium: null, high: "high" });
    expect(byId.get("unlisted")?.thinkingLevelMap).toBeUndefined();
  });
});

test("a failed limits or effort listing keeps the previous catalog instead of publishing a partial one", async () => {
  await withGateway(async (gateway) => {
    gateway.models = [{ id: "pool/vendor/alpha" }];
    gateway.limits = [{ name: "models/pool/vendor/alpha", inputTokenLimit: 262144 }];
    const provider = await loadProvider("partial-discovery");
    expect(((await provider.refreshModels!(context(true))) as ChatModel[])[0]?.contextWindow).toBe(262144);
    gateway.models = [{ id: "pool/vendor/alpha" }, { id: "pool/vendor/beta" }];
    gateway.status = 500;
    const kept = (await provider.refreshModels!(context(true))) as ChatModel[];
    expect(ids(kept)).toEqual(["pool/vendor/alpha"]);
    expect(kept[0]?.contextWindow).toBe(262144);
  });
});

test("zero catalog limits cannot poison the startup cache for every gateway model", async () => {
  await withGateway(async (gateway, cacheFile) => {
    const image = { limit: { context: 0, output: 0 }, reasoning: false };
    gateway.catalog = { images: { models: { "image-model": image } } };
    await mkdir(dirname(cacheFile), { recursive: true });
    await writeFile(join(dirname(cacheFile), "models-dev-pi.json"), JSON.stringify({
      version: 2, fetchedAt: Date.now(),
      models: { "image-model": image }, suffixes: { "image-model": image }, stripped: { "image-model": image },
    }));
    gateway.models = [{ id: "image-model" }, { id: "pool/vendor/alpha" }];
    gateway.limits = [{ name: "models/image-model", inputTokenLimit: 65536 }];
    const first = await loadProvider("zero-limits-first");
    const models = await first.refreshModels!(context(true)) as ChatModel[];
    expect(models.find((model) => model.id === "image-model")).toMatchObject({
      contextWindow: 65536, maxTokens: 16384,
    });
    const second = await loadProvider("zero-limits-second");
    expect(ids(second.models ?? [])).toEqual(expect.arrayContaining(["image-model", "pool/vendor/alpha"]));
  });
});

test("native Claude and OpenAI pool models use their own protocols", async () => {
  await withGateway(async (gateway) => {
    gateway.models = [
      { id: "claude-opus-5-5", supported_endpoint_types: ["anthropic", "openai"] },
      { id: "claude-opus-5-5-high", supported_endpoint_types: ["openai"] },
      { id: "gpt-6.1-sol", owned_by: "openai" },
      { id: "devin/gpt-6-1-sol", owned_by: "openai" },
    ];
    const models = (await (await loadProvider("routing")).refreshModels!(context(true))) as ChatModel[];
    const byId = new Map(models.map((model) => [model.id, model]));
    expect(byId.get("claude-opus-5-5")?.api).toBe("anthropic-messages");
    // Pi's Anthropic transport appends /v1/messages itself.
    expect(byId.get("claude-opus-5-5")?.baseUrl).not.toMatch(/\/v1$/);
    expect(byId.get("claude-opus-5-5")?.compat).toBeUndefined();
    expect(byId.get("claude-opus-5-5-high")?.api).toBeUndefined();
    expect(byId.get("gpt-6.1-sol")?.api).toBe("openai-responses");
    expect(byId.get("gpt-6.1-sol")?.baseUrl).toBeUndefined();
    expect(byId.get("gpt-6.1-sol")?.compat).toBeUndefined();
    expect(byId.get("devin/gpt-6-1-sol")?.api).toBeUndefined();
    const restarted = await loadProvider("routing-restart");
    expect(restarted.models?.find((model) => model.id === "gpt-6.1-sol")?.api).toBe("openai-responses");
  });
});
