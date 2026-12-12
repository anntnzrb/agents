import { Array as Arr, Effect, FileSystem, Path, Schema, String as Str } from "effect"

import { SyncedState } from "#domain/State"
import { Files } from "#platform/Files"
import { Proc, processSucceeded } from "#platform/Proc"
import { Output } from "#services/Output"

export const SYNCED_STATE_FILE = "update.json"
const GIT_TIMEOUT_MS = 60_000

export class UpdateError extends Schema.TaggedError<UpdateError, { readonly brand: unique symbol }>()(
  "UpdateError",
  { message: Schema.String },
) {}

const git = Effect.fn("Update.git")(function* (home: string, ...args: string[]) {
  const proc = yield* Proc
  const result = yield* proc.run(["git", "-C", home, ...args], { timeoutMs: GIT_TIMEOUT_MS })
  const ok = processSucceeded(result)
  const text = result.timedOut
    ? "git timed out"
    : result.outputLimited
      ? "git output limit exceeded"
      : Str.trim(ok ? result.stdout : result.stderr)
  return { ok, text: ok || text !== "" ? text : `git exited ${result.exitCode}` }
})

// A checkout on another branch or with tracked edits belongs to whoever is working in it.
const checkoutIsClean = Effect.fn("Update.checkoutIsClean")(function* (home: string) {
  const output = yield* Output
  const branch = yield* git(home, "symbolic-ref", "--short", "-q", "HEAD")
  if (!branch.ok || branch.text !== "main") {
    yield* output.warn(
      `update: skipped; checkout is on ${branch.ok ? branch.text : "detached HEAD"}, not main`,
    )
    return false
  }
  const status = yield* git(home, "status", "--porcelain", "--untracked-files=no")
  if (!status.ok) {
    yield* output.warn(`update: skipped; git status failed (${status.text})`)
    return false
  }
  if (status.text !== "") {
    const names = yield* git(home, "diff", "--name-only", "HEAD")
    yield* output.warn(
      `update: skipped; uncommitted tracked changes block pull: ${Arr.join(Str.split(names.text, /\r?\n/u), ", ") || status.text}`,
    )
    return false
  }
  return true
})

// Fast-forwards to origin/main when HEAD is behind; refuses checkouts with local commits.
const advance = Effect.fn("Update.advance")(function* (home: string) {
  const output = yield* Output
  const counts = yield* git(home, "rev-list", "--left-right", "--count", "HEAD...origin/main")
  if (!counts.ok) {
    yield* output.warn(`update: divergence check failed; keeping local checkout (${counts.text})`)
    return false
  }
  const [local, remote] = Str.split(counts.text, /\s+/u)
  if (local !== "0") {
    yield* output.warn(
      `update: local checkout has ${local} local, ${remote ?? "unknown"} upstream commits; leaving it unchanged`,
    )
    return false
  }
  const ancestor = yield* git(home, "merge-base", "--is-ancestor", "HEAD", "origin/main")
  if (!ancestor.ok) {
    yield* output.warn(`update: ancestry check failed; keeping local checkout (${ancestor.text})`)
    return false
  }
  const merged = yield* git(home, "merge", "--ff-only", "--quiet", "origin/main")
  if (!merged.ok) {
    yield* output.warn(`update: fast-forward failed; keeping local checkout (${merged.text})`)
  }
  return true
})

export const fastForwardSsot = Effect.fn("Update.fastForwardSsot")(function* (home: string) {
  const output = yield* Output
  if (!(yield* checkoutIsClean(home))) {
    return null
  }
  const fetched = yield* git(home, "fetch", "--quiet", "origin", "main")
  if (!fetched.ok) {
    yield* output.warn(`update: fetch failed; keeping local checkout (${fetched.text})`)
  }
  // Up to date (the common case) costs one fetch and one rev-parse; merges run only when behind.
  if (fetched.ok) {
    const revisions = yield* git(home, "rev-parse", "HEAD", "origin/main")
    const [head, upstream] = Str.split(revisions.text, /\s+/u)
    if (!revisions.ok || head === "" || upstream === undefined) {
      return yield* UpdateError.make({
        message: `update: cannot resolve HEAD and origin/main (${revisions.text})`,
      })
    }
    if (head === upstream) {
      return head
    }
    if (!(yield* advance(home))) {
      return null
    }
  }
  const current = yield* git(home, "rev-parse", "HEAD")
  if (!current.ok || current.text === "") {
    return yield* UpdateError.make({ message: `update: cannot resolve HEAD (${current.text})` })
  }
  return current.text
})

export const readSyncedCommit = Effect.fn("Update.readSyncedCommit")(function* (stateHome: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const content = yield* fs
    .readFileString(path.join(stateHome, SYNCED_STATE_FILE))
    .pipe(Effect.orElseSucceed(() => null))
  if (content === null) {
    return null
  }
  const decoded = yield* Schema.decodeEffect(Schema.fromJsonString(SyncedState))(content).pipe(
    Effect.orElseSucceed(() => null),
  )
  return decoded?.commit ?? null
})

export const recordSyncedCommit = Effect.fn("Update.recordSyncedCommit")(function* (
  stateHome: string,
  commit: string,
) {
  const files = yield* Files
  const path = yield* Path.Path
  const json = yield* Schema.encodeEffect(Schema.fromJsonString(SyncedState))({ commit })
  yield* files.syncTextFile(path.join(stateHome, SYNCED_STATE_FILE), `${json}\n`)
})
