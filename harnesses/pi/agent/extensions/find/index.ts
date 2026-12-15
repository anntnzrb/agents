/**
 * `find`: shared semantic evidence search for codemode scripts, judged by the classifier
 * model named in the `find.classifier` setting (`"<provider>/<model id>"`).
 *
 * 1. ripgrep lists files and ranks them by query keywords.
 * 2. Bounded workers classify every eligible file's line windows.
 * 3. Full scores go to a temporary artifact; verified ranges are reported.
 *
 * Adapted from oh-my-pi's `find` (MIT, see LICENSE).
 */
import { mkdtemp, open, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import type { ClassifierApi, ClassifierContext, ClassifierModel, Usage } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { eligible, fileScore, idf, keywords, type Passage, windows } from "./search.ts";
import { renderFindCall, renderFindResult } from "./render.ts";

const WINDOW_BYTES = 2500;
const VERIFY_BATCH = 6;
const PARALLEL = 8;
/** Verified probability a range needs to be reported. */
const THRESHOLD = 0.5;

type Classifier = ClassifierModel<ClassifierApi>;
type Registry = ExtensionContext["modelRegistry"];

export type Hit = {
  path: string;
  start: number;
  end: number;
  p: number;
  snippet: string;
  text?: string;
}

/**
 * The classifier named by `find.classifier`; the model id may contain `/`.
 * @throws when the setting is missing, unknown, or lacks credentials.
 */
export async function resolveClassifier(registry: Registry, setting: unknown): Promise<Classifier> {
  const ref = typeof setting === "string" ? setting.trim() : "";
  const slash = ref.indexOf("/");
  if (slash <= 0 || slash === ref.length - 1) {
    throw new Error('find needs a classifier model: set "find": { "classifier": "<provider>/<model id>" } in Pi settings');
  }
  const [provider, id] = [ref.slice(0, slash), ref.slice(slash + 1)];
  if (!registry.getModelOfType("classifier", provider, id)) throw new Error(`find: unknown classifier model ${ref}`);
  const model = (await registry.getAvailableOfType("classifier", provider)).find((m) => m.id === id);
  if (!model) throw new Error(`find: classifier model ${ref} has no credentials`);
  return model;
}

/** Run `run` over `items` with at most {@link PARALLEL} in flight. */
async function pool<T>(items: readonly T[], run: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  let failed = false;
  let failure: unknown;
  const worker = async () => {
    while (!failed && next < items.length) {
      try { await run(items[next++]!); }
      catch (error) { if (!failed) failure = error; failed = true; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, worker));
  if (failed) throw failure;
}

/** One `bool` question per item, keyed `k000`, `k001`, …; the `state` entries use the same keys. */
const key = (i: number) => `k${String(i).padStart(3, "0")}`;
export interface SearchRequest {
  query: string;
  path?: string;
}

interface SearchOptions {
  exec: ExtensionAPI["exec"];
  registry: Pick<Registry, "classify">;
  model: Classifier;
  cwd: string;
  searches: SearchRequest[];
  signal?: AbortSignal;
}

async function discover(root: string, words: string[], { exec, signal }: SearchOptions) {
  signal?.throwIfAborted();
  if (!(await stat(root)).isDirectory()) throw new Error(`find: not a directory: ${root}`);
  const strip = (rel: string) => rel.replace(/^\.\//, "");
  const counts = new Map<string, number[]>();
  const [listing] = await Promise.all([
    exec("rg", ["--files", "."], { cwd: root, signal }),
    ...words.map(async (word, k) => {
      const result = await exec("rg", ["--count-matches", "--null", "-i", "-F", "-e", word, "."], { cwd: root, signal });
      for (const line of result.stdout.split("\n")) {
        const [rel, n] = line.split("\0");
        if (!rel || n === undefined) continue;
        const row = counts.get(strip(rel)) ?? words.map(() => 0);
        row[k] = Number(n) || 0;
        counts.set(strip(rel), row);
      }
    }),
  ]);
  signal?.throwIfAborted();
  if (listing.code !== 0 && !(listing.code === 1 && !listing.stdout && !listing.stderr)) throw new Error(`find: rg --files failed: ${listing.stderr.trim()}`);
  const files = listing.stdout.split("\n").map(strip).filter((rel) => rel && eligible(rel));
  const weights = idf(counts, words.length, files.length);
  return files
    .map((rel) => ({ rel, lex: fileScore(counts.get(rel), weights, rel, words) }))
    .sort((a, b) => b.lex - a.lex || (a.rel < b.rel ? -1 : 1))
    .map(({ rel }) => rel);
}

function snippet(text: string, words: string[]) {
  const lines = text.split("\n");
  const line = lines.find(line => words.some(word => line.toLowerCase().includes(word))) ?? lines[0] ?? "";
  const matches = words.map(word => line.toLowerCase().indexOf(word)).filter(offset => offset >= 0);
  const offset = matches.length ? Math.max(0, Math.min(...matches) - 30) : 0;
  return (offset ? "…" : "") + line.slice(offset, offset + 100).trim();
}

export function report(query: string, hits: readonly Hit[]): string {
  if (hits.length === 0) return `No verified hits for "${query}". Rephrase, scope \`path\`, or use rg.`;
  return hits.slice(0, 16).map((h) => `${h.path}:${h.start}-${h.end}  ${h.p.toFixed(2)}  ${h.snippet}`).join("\n") + (hits.length > 16 ? `\n… ${hits.length - 16} more verified passages in the score artifact` : "");
}

export async function searchBatch(options: SearchOptions) {
  const { cwd, searches, registry, model, signal } = options;
  if (!searches.length || searches.some(s => !s.query.trim())) throw new Error("find: provide at least one nonempty query");
  const results = searches.map(({ query, path }) => ({ query: query.trim(), ...(path === undefined ? {} : { path }), hits: new Array<Hit>() }));
  const queries = results.map(({ query, path }, index) => ({ index, query, words: keywords(query), root: resolve(cwd, path ?? ".") }));
  const scopes = Map.groupBy(queries, q => q.root);
  const files = new Map<string, { root: string; file: string; group: typeof queries }[]>();
  const usage: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  let classifierRequests = 0;
  const artifact = join(await mkdtemp(join(tmpdir(), "pi-find-")), "scores.jsonl");
  const output = await open(artifact, "w");
  let writes = Promise.resolve();

  async function judge(root: string, file: string, group: typeof queries, passages: Passage[]) {
    signal?.throwIfAborted();
    const questions: ClassifierContext["questions"] = {};
    for (const [q] of group.entries()) {
      for (const [i] of passages.entries()) {
        questions[`${q}_${key(i)}`] = {
          type: "bool",
          instructions: `For searches.${key(q)} only: Does passages.${key(i)} substantively implement, define, or explain part of the search? Apply criteria.`,
          criteria: {
            true: "Supplies direct evidence for an important part of the search: an implementation, definition, substantive explanation, relevant transcript statement, or log event. A helper implementing one requested step counts.",
            false: "Does not supply the requested evidence. For implementation searches, mere calls, imports, or keyword mentions do not count; for transcript, log, or documentation searches, directly relevant statements do count.",
          },
        };
      }
    }
    classifierRequests++;
    const result = await registry.classify(model, {
      state: {
        root, file, search: null,
        searches: Object.fromEntries(group.map(({ query }, q) => [key(q), query])),
        ranges: passages.map(({ start, end }) => ({ start, end })),
        passages: Object.fromEntries(passages.map(({ text }, i) => [key(i), text])),
      },
      questions,
    }, { signal });
    if (result.stopReason !== "stop") throw new Error(`find: classifier ${model.provider}/${model.id} failed: ${result.errorMessage ?? result.stopReason}`);
    if (result.usage) {
      for (const field of ["input", "output", "cacheRead", "cacheWrite"] as const) {
        usage[field] += result.usage[field];
        usage.cost[field] += result.usage.cost[field];
      }
      usage.totalTokens += result.usage.totalTokens;
      usage.cost.total += result.usage.cost.total;
    }
    const path = relative(cwd, resolve(root, file));
    const rows: string[] = [];
    for (const [q, { index, query, words }] of group.entries()) {
      for (const [i, { start, end, text }] of passages.entries()) {
        const id = `${q}_${key(i)}`;
        const answer = result.answers[id];
        if (answer?.type !== "bool" || !Number.isFinite(answer.probability) || answer.probability < 0 || answer.probability > 1) {
          throw new Error(`find: invalid classifier answer ${id}`);
        }
        const hit = { path, start, end, text, p: answer.probability, snippet: snippet(text, words) };
        rows.push(JSON.stringify({ search: index, query, ...hit }));
        if (hit.p >= THRESHOLD) results[index]!.hits.push(hit);
      }
    }
    writes = writes.then(() => output.writeFile(rows.join("\n") + "\n"));
    await writes;
  }

  try {
    await pool([...scopes], async ([root, group]) => {
      const words = [...new Set(group.flatMap(q => q.words))];
      for (const file of await discover(root, words, options)) {
        const path = resolve(root, file);
        const work = files.get(path) ?? [];
        work.push({ root, file, group });
        files.set(path, work);
      }
    });
    await pool([...files], async ([path, work]) => {
      const buffer = await readFile(path, { signal });
      if (buffer.includes(0)) return;
      const all = windows(buffer.toString("utf8"), WINDOW_BYTES);
      for (const { root, file, group } of work) {
        for (let offset = 0; offset < all.length; offset += VERIFY_BATCH) {
          await judge(root, file, group, all.slice(offset, offset + VERIFY_BATCH));
        }
      }
    });
    signal?.throwIfAborted();
    await output.writeFile(JSON.stringify({ type: "coverage", exhaustive: true }) + "\n");
  } catch (error) {
    await output.writeFile(JSON.stringify({ type: "coverage", exhaustive: false }) + "\n");
    throw new Error(`${error instanceof Error ? error.message : String(error)}; partial scores: ${artifact}`, { cause: error });
  } finally {
    await output.close();
  }
  for (const { hits } of results) hits.sort((a, b) => b.p - a.p || a.path.localeCompare(b.path) || a.start - b.start);
  return { results, usage, artifact, coverage: { filesRead: files.size, classifierRequests, searches: searches.length, exhaustive: true } };
}

const parameters = Type.Object({
  query: Type.Optional(Type.String({ description: "Plain-language description for a single search. Use either query/path or searches, not both." })),
  path: Type.Optional(Type.String({ description: "Directory to search (default: working directory)" })),
  searches: Type.Optional(Type.Array(Type.Object({ query: Type.String(), path: Type.Optional(Type.String()) }), { minItems: 1 })),
});

export default function (pi: ExtensionAPI) {
  pi.registerTool<typeof parameters, Awaited<ReturnType<typeof searchBatch>> & { model: string; hits: Hit[] }>({
    name: "find",
    label: "Find",
    exposure: "direct",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      "Semantic evidence search across all eligible code, docs, logs, and transcripts in the requested directories. Use query/path or searches:[{query,path?}] for shared multi-query scoring. Returns structured hits, coverage, and a JSONL artifact containing every score, including low probabilities. Text display is capped, retrieval is not. Ignored files, binaries, and secrets are excluded. Call first when meaning is known but wording or location is not.",
    parameters,
    outputSchema: Type.Object({
      model: Type.String(),
      artifact: Type.String(),
      results: Type.Array(Type.Object({ query: Type.String(), path: Type.Optional(Type.String()), hits: Type.Array(Type.Object({ path: Type.String(), start: Type.Number(), end: Type.Number(), p: Type.Number(), snippet: Type.String(), text: Type.Optional(Type.String()) })) })),
      coverage: Type.Object({ filesRead: Type.Number(), classifierRequests: Type.Number(), searches: Type.Number(), exhaustive: Type.Boolean() }),
    }),
    renderCall(args, theme, context) {
      return renderFindCall(args, context, theme);
    },
    renderResult(result, { expanded }, theme, context) {
      const output = result.content.filter((part) => part.type === "text").map((part) => part.text).join("\n");
      if (result.details?.results?.length > 1) {
        return renderFindResult(undefined, output, { expanded, isError: context.isError }, theme);
      }
      return renderFindResult(result.details, output, {
        expanded, isError: context.isError, scope: "path" in context.args ? context.args.path : undefined, cwd: context.cwd,
      }, theme);
    },
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      if (params.searches ? params.query !== undefined || params.path !== undefined : !params.query?.trim()) throw new Error("find: use either query/path or searches");
      const settings = pi.getSettings() as { find?: { classifier?: unknown } };
      const model = await resolveClassifier(ctx.modelRegistry, settings.find?.classifier);
      const { results, usage, coverage, artifact } = await searchBatch({ exec: pi.exec.bind(pi), registry: ctx.modelRegistry, model, cwd: ctx.cwd, searches: params.searches ?? [{ query: params.query!, path: params.path }], signal });
      const structuredContent = { model: `${model.provider}/${model.id}`, results, coverage, artifact };
      const output = results.map((r, i) => `${results.length > 1 ? `[${i}] ${r.query} (${r.path ?? "."})\n` : ""}${report(r.query, r.hits)}`).join("\n\n");
      return { content: [{ type: "text", text: `${output}\nScores: ${artifact}` }], structuredContent, details: { ...structuredContent, usage, hits: results.flatMap((r) => r.hits) }, usage };
    },
  });
}
