import { expect, jest, test } from "bun:test";
import { Model } from "@opencode/plugin";
// Deliberately undeclared: this resolves to the single `effect` copy that `@opencode/plugin`
// installs. Declaring a version here installs a second copy whenever the two disagree, and a
// second copy owns a different Schema class, so decoding an @opencode schema with it fails.
import { Effect, Exit, Fiber, Schema, Scope } from "effect";
import { TestClock } from "effect/testing";
import discovery from "../plugins/cliproxy";
import t3c from "../plugins/t3c";
import tmap from "../plugins/tmap";
import autobg from "../plugins/autobg/tui";

// One macrotask turn drains every pending microtask, however many hops the fiber takes.
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

const catalogModel = (id: string, fields: Partial<Model.Info>): Model.Info => ({
  ...Model.Info.default("google" as never, id as never),
  ...fields,
});

const noHooks = { hook: () => Effect.succeed({ dispose: Effect.void }) };

const LIMITS_URL = "http://gateway/v1beta/models";
const EFFORTS_URL = "http://gateway/v1/models?client_version=999.0.0";

test("discovery enriches gateway models from the models.dev provider records", async () => {
  let down = true;
  let gateway: Array<{ id: unknown; owned_by?: string }> = [
    { id: "gemini-3.8-flash-high", owned_by: "antigravity" },
    { id: "pool/vendor/unknown" },
    { id: null },
  ];
  const requests: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    requests.push(url);
    if (down) return new Response(null, { status: 503 });
    if (url === LIMITS_URL || url === EFFORTS_URL) return Response.json({ models: [] });
    if (url !== "http://gateway/v1/models") throw new Error(`Unexpected URL: ${url}`);
    return Response.json({ data: gateway });
  }) as typeof fetch;
  const flash = catalogModel("gemini-3.8-flash", {
    name: "Gemini Flash",
    family: "gemini-flash" as never,
    limit: { context: 1000000, output: 64000 },
    capabilities: { tools: true, input: ["text", "image"], output: ["text"] },
    cost: [{ input: 1, output: 2, cache: { read: 0.1, write: 0 } }] as never,
    variants: ["minimal", "low", "medium", "high"].map((id) => ({ id: id as never, settings: { thinkingLevel: id } })),
  });
  const narrow = catalogModel("gemini-3.8-flash", { name: "Narrow", limit: { context: 1000, output: 100 } });
  const records = [
    { provider: { id: "google" }, models: new Map([["gemini-3.8-flash", flash]]) },
    { provider: { id: "other" }, models: new Map([["vendor/gemini-3.8-flash", narrow]]) },
  ];
  let models: readonly Model.Info[] = [];
  let adds = 0;
  const transforms: Array<(editor: unknown) => void> = [];
  const editor = {
    list: () => records,
    add({ info, models: value }: { info: { id: string; settings?: { baseURL?: string } }; models: readonly Model.Info[] }) {
      expect(info.id).toBe("cliproxy");
      expect(info.settings?.baseURL).toBe("http://gateway/v1/");
      adds++;
      models = value;
    },
  };
  let reloads = 0;
  const ctx = { options: { baseURL: "http://gateway/v1/" }, session: noHooks, provider: {
    transform: (callback: (editor: unknown) => void) => Effect.sync(() => {
      transforms.push(callback);
      callback(editor);
      return { dispose: Effect.void };
    }),
    reload: () => Effect.sync(() => {
      reloads++;
      for (const transform of transforms) transform(editor);
    }),
  } };
  // Fire the poller on virtual time, then let its real fetch promise settle.
  const tick = TestClock.adjust("5 minutes").pipe(Effect.andThen(Effect.promise(flush)));
  try {
    await Effect.gen(function* () {
      const scope = yield* Scope.make();
      yield* discovery.effect(ctx as never).pipe(Scope.provide(scope));
      expect(adds).toBe(0); // A gateway outage at boot publishes nothing.
      down = false;
      yield* tick;
      expect(reloads).toBe(1);
      expect(models).toHaveLength(2);
      for (const model of models) Schema.decodeUnknownSync(Model.Info)(model);
      expect(models[0]).toMatchObject({
        id: "gemini-3.8-flash-high", modelID: "gemini-3.8-flash-high", providerID: "cliproxy",
        name: "Gemini Flash (antigravity)", family: "gemini-flash", limit: { context: 1000000, output: 64000 },
        capabilities: { tools: true, input: ["text", "image"], output: ["text"] },
        cost: [{ input: 1, output: 2, cache: { read: 0.1, write: 0 } }],
        variants: [
          { id: "minimal", settings: { reasoningEffort: "minimal", reasoningSummary: "auto" } },
          { id: "low", settings: { reasoningEffort: "low" } },
          { id: "medium", settings: { reasoningEffort: "medium" } },
          { id: "high", settings: { reasoningEffort: "high" } },
        ],
      });
      expect(models[0].variants[0].settings).not.toHaveProperty("thinkingLevel");
      expect(models[1]).toMatchObject({ name: "pool/vendor/unknown (pool)", limit: { context: 200000, output: 32000 } });
      // Unknown ids without catalog data fall back to the Responses effort ladder so cycling works.
      expect(models[1].variants.map((variant) => variant.id)).toEqual(
        ["none", "minimal", "low", "medium", "high", "xhigh"],
      );
      const before = models;
      const requestCount = requests.length;
      transforms[0](editor);
      expect(models).toEqual(before);
      expect(requests).toHaveLength(requestCount); // Replaying transforms never performs I/O.
      yield* tick;
      expect(reloads).toBe(1); // An unchanged inventory does not reload providers.
      down = true;
      yield* tick;
      expect(reloads).toBe(1); // A failed refresh keeps the last inventory.
      expect(models).toEqual(before);
      down = false;
      gateway = [{ id: "gemini-3.8-flash-high", owned_by: "antigravity" }];
      yield* tick;
      expect(reloads).toBe(2);
      expect(models.map((model) => model.id)).toEqual(["gemini-3.8-flash-high"]);
      expect(transforms).toHaveLength(1);
      yield* Scope.close(scope, Exit.void);
      const count = requests.length;
      yield* tick;
      expect(requests).toHaveLength(count); // Closing the plugin scope interrupts the poller.
    }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("gateway limits and effort levels win over the catalog, and a partial listing keeps the inventory", async () => {
  const levels = (...efforts: string[]) => efforts.map((effort) => ({ effort, description: effort }));
  let limitsStatus = 200;
  let listing = [{ id: "pool/vendor/known" }, { id: "partial" }, { id: "plain" }, { id: "unlisted" }];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    if (url === LIMITS_URL) {
      return Response.json({ models: [
        { name: "models/pool/vendor/known", inputTokenLimit: 262144, outputTokenLimit: 64000 },
        { name: "models/partial", inputTokenLimit: 200000 },
        { name: "models/plain", inputTokenLimit: 0 },
      ] }, { status: limitsStatus });
    }
    if (url === EFFORTS_URL) {
      return Response.json({ models: [
        { slug: "pool/vendor/known", supported_reasoning_levels: levels("low", "high", "xhigh", "max", "ultra", "persistent") },
        { slug: "partial", supported_reasoning_levels: levels("none", "max") },
        { slug: "plain", supported_reasoning_levels: [] },
      ] });
    }
    return Response.json({ data: listing });
  }) as typeof fetch;
  // The catalog row offers efforts the gateway does not accept for "known".
  const known = catalogModel("known", {
    limit: { context: 1000000, output: 128000 },
    variants: ["minimal", "low", "medium", "high"].map((id) => ({ id: id as never, settings: { reasoningEffort: id } })),
  });
  const partial = catalogModel("partial", { limit: { context: 400000, output: 32000 } });
  const records = [{ provider: { id: "google" }, models: new Map([["known", known], ["partial", partial]]) }];
  let models: readonly Model.Info[] = [];
  const transforms: Array<(editor: unknown) => void> = [];
  const editor = { list: () => records, add: ({ models: value }: { models: readonly Model.Info[] }) => { models = value; } };
  const ctx = { options: { baseURL: "http://gateway/v1" }, session: noHooks, provider: {
    transform: (callback: (editor: unknown) => void) => Effect.sync(() => {
      transforms.push(callback);
      callback(editor);
      return { dispose: Effect.void };
    }),
    reload: () => Effect.sync(() => { for (const transform of transforms) transform(editor); }),
  } };
  const tick = TestClock.adjust("5 minutes").pipe(Effect.andThen(Effect.promise(flush)));
  try {
    await Effect.gen(function* () {
      const scope = yield* Scope.make();
      yield* discovery.effect(ctx as never).pipe(Scope.provide(scope));
      for (const model of models) Schema.decodeUnknownSync(Model.Info)(model);
      const byId = new Map(models.map((model) => [model.id as string, model]));
      const variants = (id: string) => byId.get(id)?.variants.map((variant) => variant.id);
      expect(byId.get("pool/vendor/known")?.limit).toEqual({ context: 262144, output: 64000 });
      expect(byId.get("partial")?.limit).toEqual({ context: 200000, output: 32000 });
      expect(byId.get("plain")?.limit).toEqual({ context: 200000, output: 32000 });
      // Work modes are not efforts; the gateway list replaces the catalog's.
      expect(variants("pool/vendor/known")).toEqual(["low", "high", "xhigh", "max"]);
      expect(byId.get("partial")?.variants[0]?.settings).toMatchObject({ reasoningEffort: "none" });
      expect(variants("partial")).toEqual(["none", "max"]);
      // An empty gateway list means the gateway strips reasoning, so no variants.
      expect(variants("plain")).toEqual([]);
      expect(variants("unlisted")).toEqual(["none", "minimal", "low", "medium", "high", "xhigh"]);

      const before = models;
      listing = [...listing, { id: "newcomer" }];
      limitsStatus = 500;
      yield* tick;
      expect(models).toEqual(before); // A failed limits request keeps the whole previous inventory.
      yield* Scope.close(scope, Exit.void);
    }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("discovery bounds a hung gateway at boot and aborts its request", async () => {
  let aborted = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = ((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
    init.signal!.addEventListener("abort", () => {
      aborted++;
      reject(init.signal!.reason);
    });
  })) as typeof fetch;
  let adds = 0;
  const ctx = { options: { baseURL: "http://gateway/v1" }, session: noHooks, provider: {
    transform: (callback: (editor: unknown) => void) => Effect.sync(() => {
      callback({ list: () => [], add: () => adds++ });
      return { dispose: Effect.void };
    }),
    reload: () => Effect.void,
  } };
  try {
    await Effect.gen(function* () {
      const scope = yield* Scope.make();
      const setup = yield* discovery.effect(ctx as never).pipe(Scope.provide(scope), Effect.forkChild);
      yield* Effect.promise(flush);
      yield* TestClock.adjust("10 seconds");
      yield* Fiber.join(setup);
      expect(aborted).toBe(3); // The listing, limits, and effort requests.
      expect(adds).toBe(0);
      yield* Scope.close(scope, Exit.void);
    }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("an exhausted quota or a rate limit that resets in minutes stops retrying", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({ data: [], models: [] })) as unknown as typeof fetch;
  let retry: (event: unknown) => Effect.Effect<void> = () => Effect.die("retry hook not registered");
  const ctx = { options: { baseURL: "http://gateway/v1" }, provider: {
    transform: () => Effect.succeed({ dispose: Effect.void }),
    reload: () => Effect.void,
  }, session: { hook: (name: string, callback: typeof retry, options: unknown) => Effect.sync(() => {
    expect(name).toBe("retry");
    expect(options).toEqual({ providerID: "cliproxy" });
    retry = callback;
    return { dispose: Effect.void };
  }) } };
  const decide = (type: string, message: string, retryAfterMs?: number) => Effect.gen(function* () {
    const event = { error: { type, message, retryAfterMs }, decision: { retry: true, delay: 2000 } };
    yield* retry(event);
    return event.decision.retry;
  });
  const limit = (reset: string) =>
    `All credentials for model devin/swe-2-1 are cooling down (last error: Reached free model rate limit. Your limit will reset in ${reset} (at 18:05 UTC).)`;
  const cooldown = "All credentials for model devin/swe-2-1 are cooling down";
  const exhausted = `${cooldown} (last error: devin upstream error (failed_precondition): Your weekly usage quota has been exhausted.)`;
  try {
    await Effect.gen(function* () {
      const scope = yield* Scope.make();
      yield* discovery.effect(ctx as never).pipe(Scope.provide(scope));
      expect(yield* decide("provider.rate-limit", limit("26 minutes"))).toBe(false);
      expect(yield* decide("provider.rate-limit", limit("1 minute"))).toBe(false);
      expect(yield* decide("provider.rate-limit", limit("55 seconds"))).toBe(true);
      expect(yield* decide("provider.rate-limit", "Too many requests")).toBe(true);
      expect(yield* decide("provider.transport", limit("26 minutes"))).toBe(true);
      // The gateway sends its cooldown as Retry-After, which can be shorter than the quota's own reset.
      expect(yield* decide("provider.rate-limit", exhausted, 259_200_000)).toBe(false);
      expect(yield* decide("provider.rate-limit", exhausted, 20_000)).toBe(false);
      expect(yield* decide("provider.rate-limit", cooldown, 60_000)).toBe(false);
      expect(yield* decide("provider.rate-limit", cooldown, 59_000)).toBe(true);
      yield* Scope.close(scope, Exit.void);
    }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("discovery keeps polling after a provider reload dies", async () => {
  let version = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) =>
    url.endsWith("/v1/models")
      ? Response.json({ data: [{ id: `model-${version++}` }] })
      : Response.json({ models: [] })) as typeof fetch;
  let reloads = 0;
  const ctx = { options: { baseURL: "http://gateway/v1" }, session: noHooks, provider: {
    transform: () => Effect.succeed({ dispose: Effect.void }),
    reload: () => Effect.sync(() => {
      if (++reloads === 1) throw new Error("reload exploded");
    }),
  } };
  const tick = TestClock.adjust("5 minutes").pipe(Effect.andThen(Effect.promise(flush)));
  try {
    await Effect.gen(function* () {
      const scope = yield* Scope.make();
      yield* discovery.effect(ctx as never).pipe(Scope.provide(scope));
      yield* tick;
      yield* tick;
      expect(reloads).toBe(2); // The defect in the first reload did not end the poller.
      yield* Scope.close(scope, Exit.void);
    }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("continuation rewrites every text-only dot in place and leaves the system prompt alone", async () => {
  let hook: (event: any) => void = () => { throw new Error("hook not registered"); };
  await tmap.setup({ session: { hook: async (name: string, callback: typeof hook) => {
    expect(name).toBe("context");
    hook = callback;
  } } } as never);
  const dot = { role: "user", content: [{ type: "text", text: " . " }] };
  const later = { role: "user", content: [{ type: "text", text: "new task" }] };
  const event = { messages: [dot, { role: "assistant", content: [] }, later], system: [] };
  hook(event);
  // An older dot keeps its rewrite so replayed history stays byte-identical for the prompt cache.
  expect(event.messages[0].content[0].text).toContain("MUST resume most recent intent");
  expect(event.messages[2]).toBe(later);
  expect(event.system).toEqual([]);
  expect(dot.content[0].text).toBe(" . "); // Persisted input is not mutated.
  for (const messages of [
    [{ role: "user", content: [{ type: "text", text: "ordinary" }] }],
    [{ role: "assistant", content: [{ type: "text", text: "." }] }],
    [{ role: "user", content: [...dot.content, { type: "media", mediaType: "image/png", data: "x" }] }],
    [],
  ]) {
    const unchanged = { messages, system: [] };
    const snapshot = structuredClone(unchanged);
    hook(unchanged);
    expect(unchanged).toEqual(snapshot);
  }
});

test("autobg backgrounds an open session whose tool call outlives the threshold", async () => {
  jest.useFakeTimers();
  const handlers = new Map<string, (event: any) => void>();
  const backgrounded: string[] = [];
  let tabs = [{ sessionID: "tab" }, { sessionID: "unknown" }];
  let route = "open";
  const cleanup = await autobg.setup({
    data: {
      on: (type: string, handler: (event: any) => void) => {
        handlers.set(type, handler);
        return () => handlers.delete(type);
      },
      session: {
        get: (id: string) => id === "unknown" ? undefined : id === "child" ? { parentID: "open" } : {},
        root: (id: string) => id === "child" ? "open" : id,
      },
    },
    ui: { router: { current: () => ({ type: "session", sessionID: route }) }, tabs: { list: () => tabs } },
    client: { session: { background: async ({ sessionID }: { sessionID: string }) => { backgrounded.push(sessionID); } } },
  } as never);
  const call = (sessionID: string, id: string, executed = false) =>
    handlers.get("session.tool.called")!({ data: { sessionID, id, executed } });
  try {
    call("open", "fast");
    handlers.get("session.tool.success")!({ data: { sessionID: "open", id: "fast" } });
    call("open", "failed");
    handlers.get("session.tool.failed")!({ data: { sessionID: "open", id: "failed" } });
    call("headless", "slow");
    call("unknown", "slow");
    call("open", "hosted", true);
    call("open", "slow");
    call("tab", "slow");
    jest.advanceTimersByTime(4999);
    expect(backgrounded).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(backgrounded).toEqual(["open", "tab"]);
    tabs = [];
    route = "child";
    call("tab", "later");
    call("child", "slow");
    jest.advanceTimersByTime(5000);
    expect(backgrounded).toEqual(["open", "tab"]);
    call("open", "viewing-child");
    jest.advanceTimersByTime(5000);
    expect(backgrounded).toEqual(["open", "tab", "open"]);
    call("open", "disposed");
  } finally {
    (cleanup as () => void)();
    jest.advanceTimersByTime(5000);
    jest.useRealTimers();
  }
  expect(backgrounded).toEqual(["open", "tab", "open"]);
  expect(handlers.size).toBe(0);
});

test("t3c asks only T3 Code sessions to load the skill, identically for every replaying request", async () => {
  const hooks = new Map<string, (event: any) => void>();
  await t3c.setup({ session: { hook: async (name: string, callback: (event: any) => void) => {
    hooks.set(name, callback);
  } } } as never);
  expect([...hooks.keys()].sort()).toEqual(["compaction", "context", "generate"]);
  const added = [...hooks.values()].map((hook) => {
    const outside = { system: [{ type: "text", text: "Instructions that mention t3-code." }] };
    hook(outside);
    expect(outside.system).toHaveLength(1);
    const marked = { type: "text", text: 'Base.\n<context key="t3-code">\nruntime\n</context>' };
    const inside = { system: [marked] };
    hook(inside);
    expect(inside.system).toHaveLength(2);
    expect(inside.system[0]).toBe(marked);
    return inside.system[1]!.text;
  });
  expect(added[0]).toContain("load t3c");
  expect(new Set(added).size).toBe(1);
});
