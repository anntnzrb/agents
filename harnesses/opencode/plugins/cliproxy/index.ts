import { Model, Plugin, Provider } from "@opencode/plugin/effect";
import type { ProviderRecord } from "@opencode/plugin/effect/provider";
import { Effect, Option, Schema } from "effect";

const PROVIDER_ID = Provider.ID.make("cliproxy");
// The effort catalog is several megabytes; discovery reads it alongside the listing.
const GATEWAY_TIMEOUT = "10 seconds";
const REFRESH_INTERVAL = "5 minutes";

// Rate limits that waiting will not clear soon: a Retry-After of a minute or more, or a message such as
// "Your limit will reset in 26 minutes" or "Your weekly usage quota has been exhausted".
const LONG_RETRY_MS = 60_000;
const LONG_RESET_PATTERN = /\breset(?:s)? in \d+ (?:minute|hour|day)s?\b|\bquota has been exhausted\b/i;

const QUALIFIER_PATTERN = /-(minimal|low|medium|high|xhigh|max|thinking)$/i;

// Matches upstream Variant.resolve for openaiResponses, the route of @opencode/ai/providers/openai.
const DEFAULT_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh"] as const;
const EFFORTS: ReadonlySet<string> = new Set([...DEFAULT_EFFORTS, "max"]);

interface GatewayLimits {
	context?: number;
	output?: number;
}

interface GatewayModel {
	id: string;
	ownedBy: string | undefined;
	limits: GatewayLimits | undefined;
	efforts: readonly string[] | undefined;
}

class GatewayError extends Schema.TaggedError<GatewayError>()("cliproxy.GatewayError", {
	message: Schema.String,
	cause: Schema.optional(Schema.Defect()),
}) {}

const GatewayPayload = Schema.Struct({ data: Schema.optional(Schema.Array(Schema.Unknown)) });
const decodeEntry = Schema.decodeUnknownOption(
	Schema.Struct({ id: Schema.NonEmptyString, owned_by: Schema.optional(Schema.Unknown) }),
);
const decodeNonEmpty = Schema.decodeUnknownOption(Schema.NonEmptyString);
const ListedPayload = Schema.Struct({ models: Schema.optional(Schema.Array(Schema.Unknown)) });
const decodeLimits = Schema.decodeUnknownOption(
	Schema.Struct({
		name: Schema.String,
		inputTokenLimit: Schema.optional(Schema.Unknown),
		outputTokenLimit: Schema.optional(Schema.Unknown),
	}),
);
const decodeEfforts = Schema.decodeUnknownOption(
	Schema.Struct({
		slug: Schema.String,
		supported_reasoning_levels: Schema.Array(Schema.Unknown),
	}),
);
const decodeEffort = Schema.decodeUnknownOption(Schema.Struct({ effort: Schema.String }));

function positiveLimit(value: unknown): number | undefined {
	return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

// The Gemini-format listing reports a limit only when the gateway knows it; the OpenAI-format
// listing omits limits and the Codex catalog fills unknown ones from a template.
function gatewayLimits(models: readonly unknown[]): Map<string, GatewayLimits> {
	const limits = new Map<string, GatewayLimits>();
	for (const raw of models) {
		const model = Option.getOrUndefined(decodeLimits(raw));
		if (model === undefined) continue;
		const context = positiveLimit(model.inputTokenLimit);
		const output = positiveLimit(model.outputTokenLimit);
		if (context !== undefined || output !== undefined) {
			limits.set(model.name.replace(/^models\//, ""), { context, output });
		}
	}
	return limits;
}

// Work modes such as ultra and persistent are not reasoning levels and are dropped.
function gatewayEfforts(models: readonly unknown[]): Map<string, string[]> {
	const efforts = new Map<string, string[]>();
	for (const raw of models) {
		const model = Option.getOrUndefined(decodeEfforts(raw));
		if (model === undefined) continue;
		efforts.set(
			model.slug,
			model.supported_reasoning_levels.flatMap((level) => {
				const effort = Option.getOrUndefined(decodeEffort(level))?.effort;
				return effort !== undefined && EFFORTS.has(effort) ? [effort] : [];
			}),
		);
	}
	return efforts;
}

interface Catalog {
	exact: Map<string, Model.Info>;
	suffix: Map<string, Model.Info>;
	stripped: Map<string, Model.Info>;
}

function segment(id: string): string {
	return id.includes("/") ? id.slice(id.lastIndexOf("/") + 1) : id;
}

function stripQualifier(id: string): string {
	return id.replace(QUALIFIER_PATTERN, "");
}

function keepWidest(map: Map<string, Model.Info>, key: string, model: Model.Info): void {
	const current = map.get(key);
	if (!current || model.limit.context > current.limit.context) map.set(key, model);
}

// OpenCode's models.dev plugin contributes every catalog provider before this transform runs.
function catalog(records: readonly ProviderRecord[]): Catalog {
	const index: Catalog = { exact: new Map(), suffix: new Map(), stripped: new Map() };
	for (const record of records) {
		if (record.provider.id === PROVIDER_ID) continue;
		for (const [id, model] of record.models) {
			const suffix = segment(id);
			keepWidest(index.exact, id, model);
			keepWidest(index.suffix, suffix, model);
			keepWidest(index.stripped, stripQualifier(suffix), model);
		}
	}
	return index;
}

function lookup(index: Catalog, id: string): Model.Info | undefined {
	return (
		index.exact.get(id) ??
		index.suffix.get(id) ??
		index.stripped.get(stripQualifier(id)) ??
		index.stripped.get(stripQualifier(segment(id)))
	);
}

// Catalog variants are spelled for the source package and mix effort levels with thinking toggles
// and token budgets. An effort variant names its own id in its settings, such as
// reasoningEffort, effort, or thinkingLevel; only those ids carry over to the Responses route.
function isEffort(variant: Model.Info["variants"][number]): boolean {
	if (!EFFORTS.has(variant.id)) return false;
	const settings = JSON.stringify(variant.settings ?? {});
	return settings === "{}" ? variant.id !== "none" : settings.includes(`"${variant.id}"`);
}

// The gateway's own effort list wins because it rejects or clamps every other level; an empty
// list means it strips reasoning, so the model gets no variants.
function toVariants(gateway: readonly string[] | undefined, entry: Model.Info | undefined): Model.Info["variants"] {
	const catalog = (entry?.variants ?? []).filter(isEffort).map((variant) => variant.id);
	const efforts = gateway ?? (catalog.length > 0 ? catalog : DEFAULT_EFFORTS);
	return efforts.map((effort) => ({
		id: Model.VariantID.make(effort),
		settings: {
			reasoningEffort: effort,
			reasoningSummary: "auto",
			include: ["reasoning.encrypted_content"],
		},
	}));
}

// Gateway limits come from the upstream or its curated registry; the catalog fills the rest. The
// gateway's input limit is the context window, so a catalog input limit no longer applies with it:
// compaction takes the smaller of the two.
function toLimit(gateway: GatewayLimits | undefined, fallback: Model.Info["limit"]): Model.Info["limit"] {
	return {
		...(gateway?.context === undefined ? fallback : { context: gateway.context, output: fallback.output }),
		...(gateway?.output !== undefined && { output: gateway.output }),
	};
}

function toModel(model: GatewayModel, entry: Model.Info | undefined): Model.Info {
	// Multi-segment gateway ids are <pool>/<vendor>/<model>; the pool
	// distinguishes upstreams that vend the same model. Single-segment ids
	// come from OAuth pools, so fall back to the gateway-reported owner.
	const pool = model.id.includes("/") ? model.id.slice(0, model.id.indexOf("/")) : model.ownedBy;
	const name = entry?.name ?? model.id;
	const base = Model.Info.default(PROVIDER_ID, Model.ID.make(model.id));
	return {
		...base,
		name: pool ? `${name} (${pool})` : name,
		// OpenCode picks the title agent's small model and groups model versions by family.
		...(entry?.family && { family: entry.family }),
		time: { released: entry?.time.released ?? 0 },
		capabilities: {
			tools: entry?.capabilities.tools ?? true,
			input: entry ? [...entry.capabilities.input] : ["text"],
			output: ["text"],
		},
		variants: toVariants(model.efforts, entry),
		limit: toLimit(model.limits, entry?.limit ?? base.limit),
		cost: entry ? structuredClone([...entry.cost]) : base.cost,
	};
}

// One effect per document, so the abort signal covers a gateway that stalls after sending headers.
function fetchDocument<S extends Schema.Top>(url: string, schema: S) {
	return Effect.tryPromise({
		try: async (signal) => {
			const response = await fetch(url, { signal });
			if (!response.ok) throw new Error(`HTTP ${response.status}`);
			return (await response.json()) as unknown;
		},
		catch: (cause) => new GatewayError({ message: `GET ${url} failed`, cause }),
	}).pipe(
		Effect.flatMap(Schema.decodeUnknownEffect(schema)),
		Effect.mapError((cause) =>
			cause instanceof GatewayError
				? cause
				: new GatewayError({ message: `GET ${url} returned an unexpected payload`, cause }),
		),
	);
}

const fetchInventory = Effect.fn("cliproxy.fetchInventory")(
	function* (baseURL: string) {
		const origin = baseURL.replace(/\/v1$/, "");
		const [payload, limits, efforts] = yield* Effect.all(
			[
				fetchDocument(`${baseURL}/models`, GatewayPayload),
				fetchDocument(`${origin}/v1beta/models`, ListedPayload),
				// Any version at or above Codex 0.144 makes the gateway list xhigh and max.
				fetchDocument(`${baseURL}/models?client_version=999.0.0`, ListedPayload),
			],
			{ concurrency: "unbounded" },
		);
		const limitsById = gatewayLimits(limits.models ?? []);
		const effortsById = gatewayEfforts(efforts.models ?? []);
		return (payload.data ?? []).flatMap((raw): GatewayModel[] =>
			Option.match(decodeEntry(raw), {
				onNone: () => [],
				onSome: (entry) => [{
					id: entry.id,
					ownedBy: Option.getOrUndefined(decodeNonEmpty(entry.owned_by)),
					limits: limitsById.get(entry.id),
					efforts: effortsById.get(entry.id),
				}],
			}),
		);
	},
	Effect.timeout(GATEWAY_TIMEOUT),
);

export default Plugin.define({
	id: "cliproxy",
	effect: Effect.fn("cliproxy")(function* (ctx) {
		const baseURL = Option.getOrUndefined(decodeNonEmpty(ctx.options.baseURL));
		if (baseURL === undefined) return yield* Effect.logWarning("cliproxy requires the baseURL plugin option");
		const endpoint = baseURL.replace(/\/+$/, "");

		// Written only by the refresh below; read by the synchronous transform on every replay.
		let inventory: readonly GatewayModel[] = [];
		const refresh = Effect.gen(function* () {
			const next = yield* fetchInventory(endpoint);
			if (next.length === 0 || JSON.stringify(next) === JSON.stringify(inventory)) return false;
			inventory = next;
			return true;
		}).pipe(
			Effect.catch((cause) => Effect.logWarning("cliproxy model discovery failed", { cause }).pipe(Effect.as(false))),
		);

		yield* refresh;
		yield* ctx.provider.transform((editor) => {
			if (inventory.length === 0) return;
			const index = catalog(editor.list());
			editor.add({
				info: { ...Provider.Info.empty(PROVIDER_ID), activation: "enabled", settings: { baseURL } },
				models: inventory.map((model) => toModel(model, lookup(index, model.id))),
			});
		});

		// OpenCode would keep retrying until the reset. Failing at once lets the caller switch models.
		yield* ctx.session.hook(
			"retry",
			(event) =>
				Effect.sync(() => {
					const { type, message, retryAfterMs = 0 } = event.error;
					if (type === "provider.rate-limit" && (retryAfterMs >= LONG_RETRY_MS || LONG_RESET_PATTERN.test(message))) {
						event.decision = { retry: false };
					}
				}),
			{ providerID: PROVIDER_ID },
		);

		// The plugin scope interrupts the poller on unload or reload. `reload` cannot fail, so only a
		// defect reaches the catch; logging it keeps one bad reload from ending discovery for good.
		yield* refresh.pipe(
			Effect.flatMap((changed) => (changed ? ctx.provider.reload() : Effect.void)),
			Effect.catchDefect((defect) => Effect.logError("cliproxy provider reload failed", { defect })),
			Effect.delay(REFRESH_INTERVAL),
			Effect.forever,
			Effect.forkScoped,
		);
	}),
});
