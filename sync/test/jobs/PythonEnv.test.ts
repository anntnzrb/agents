import { afterEach, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Effect, Layer } from "effect"

import { ensurePythonEnv } from "#jobs/PythonEnv"
import { Proc, ProcLive } from "#platform/Proc"
import { Output } from "#services/Output"

const roots: string[] = []
const interpreter = process.platform === "win32" ? "Scripts/python.exe" : "bin/python"
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})
test("python bootstrap skips an existing environment and warns if uv is missing", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "python-env-"))
  roots.push(home)
  const warnings: string[] = []
  const proc = Proc.of({
    commandExists: () => Effect.succeed(false),
    resolveExecutable: () => Effect.succeedNone,
    runAttached: () => Effect.succeed(0),
    run: (args) =>
      Effect.sync(() => ({
        exitCode: args[0] !== undefined && existsSync(args[0]) ? 0 : 1,
        stdout: "",
        stderr: "",
        timedOut: false,
        outputLimited: false,
      })),
    outcome: () => Effect.succeed({ _tag: "Success" }),
  })
  const output = Output.of({
    write: () => Effect.void,
    writeError: () => Effect.void,
    err: () => Effect.void,
    warn: (message) =>
      Effect.sync(() => {
        warnings.push(message)
      }),
  })
  const layer = Layer.mergeAll(
    BunFileSystem.layer,
    BunPath.layer,
    Layer.succeed(Proc, proc),
    Layer.succeed(Output, output),
  )
  const python = path.join(home, ".omp/python-env", interpreter)
  mkdirSync(path.dirname(python), { recursive: true })
  writeFileSync(python, "")
  await Effect.runPromise(ensurePythonEnv(home, [".omp", "python-env"], 1000).pipe(Effect.provide(layer)))
  expect(warnings).toEqual([])
  rmSync(python)
  await Effect.runPromise(ensurePythonEnv(home, [".omp", "python-env"], 1000).pipe(Effect.provide(layer)))
  expect(warnings).toEqual(["uv not found; skipping python-env bootstrap."])
})

test("a failed interpreter lookup cannot trigger uv venv --clear using partial output", async () => {
  const calls: string[][] = []
  const proc = await Effect.runPromise(Proc.pipe(Effect.provide(ProcLive)))
  const layer = Layer.mergeAll(
    BunPath.layer,
    Layer.succeed(
      Proc,
      Proc.of({
        ...proc,
        commandExists: () => Effect.succeed(true),
        run: (args) =>
          Effect.sync(() => {
            calls.push([...args])
            return {
              exitCode: args[2] === "install" ? 0 : 1,
              stdout: "/partial",
              stderr: "",
              timedOut: false,
              outputLimited: false,
            }
          }),
      }),
    ),
    Layer.succeed(
      Output,
      Output.of({
        write: () => Effect.void,
        writeError: () => Effect.void,
        err: () => Effect.void,
        warn: () => Effect.void,
      }),
    ),
  )
  await Effect.runPromise(ensurePythonEnv("/home/test", ["env"], 1000).pipe(Effect.provide(layer)))
  expect(calls).toEqual([
    [path.join("/home/test/env", interpreter), "--version"],
    ["uv", "python", "install"],
    ["uv", "python", "find"],
  ])
})
