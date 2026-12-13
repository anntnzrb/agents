import { randomUUID } from "node:crypto"
import { lstatSync, readlinkSync, renameSync, symlinkSync, unlinkSync } from "node:fs"
import nodePath from "node:path"

import { Context, Effect, Layer, Option, Schema } from "effect"

export class LinksError extends Schema.TaggedError<LinksError, { readonly brand: unique symbol }>()(
  "LinksError",
  {
    path: Schema.String,
    operation: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `${this.operation} ${this.path}: ${String(this.cause)}`
  }
}

export class Links extends Context.Service<
  Links,
  {
    readonly readLinkTarget: (path: string) => Effect.Effect<Option.Option<string>, LinksError>
    readonly replaceLink: (path: string, target: string) => Effect.Effect<void, LinksError>
  }
>()("agents-sync/platform/Links") {}

const isMissing = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ENOENT"

const unlinkIfPresent = (path: string): void => {
  try {
    unlinkSync(path)
  } catch (error) {
    if (!isMissing(error)) {
      throw error
    }
  }
}

const { dirname, isAbsolute, relative, resolve } = nodePath
const windows = process.platform === "win32"

const readTarget = (path: string): Option.Option<string> => {
  try {
    if (!lstatSync(path).isSymbolicLink()) {
      throw new Error(`cache entry is not a symlink: ${path}`)
    }
    const target = readlinkSync(path)
    // Junctions report absolute targets; normalize back to the relative form
    // the publisher uses so idempotence comparisons match.
    return Option.some(windows && isAbsolute(target) ? relative(dirname(path), target) : target)
  } catch (error) {
    if (isMissing(error)) {
      return Option.none<string>()
    }
    throw error
  }
}

const readLinkTarget = Effect.fn("Links.readLinkTarget")(function* (path: string) {
  return yield* Effect.try({
    try: () => readTarget(path),
    catch: (cause) => LinksError.make({ path, operation: "read link", cause }),
  })
})

const replaceLink = Effect.fn("Links.replaceLink")(function* (path: string, target: string) {
  yield* Effect.try({
    try: () => {
      const existing = readTarget(path)
      if (Option.isSome(existing) && existing.value === target) {
        return
      }
      const temp = `${path}.${randomUUID()}.tmp`
      // Junctions store absolute targets but need no privilege on Windows,
      // unlike directory symlinks; the absolute form also matches readlinkSync.
      if (windows) {
        symlinkSync(resolve(dirname(path), target), temp, "junction")
      } else {
        symlinkSync(target, temp)
      }
      try {
        if (!windows || Option.isNone(existing)) {
          renameSync(temp, path)
          return
        }
        // Windows cannot rename over a junction. Keep the previous pointer for rollback.
        const previous = `${temp}.old`
        renameSync(path, previous)
        try {
          renameSync(temp, path)
        } catch (error) {
          renameSync(previous, path)
          throw error
        }
        unlinkIfPresent(previous)
      } finally {
        unlinkIfPresent(temp)
      }
    },
    catch: (cause) => LinksError.make({ path, operation: "replace link", cause }),
  })
})

export const LinksPosix = Layer.succeed(Links, Links.of({ readLinkTarget, replaceLink }))
