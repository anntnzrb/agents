import { Effect, Path, String as Str } from "effect"

import { Proc, processSucceeded } from "#platform/Proc"
import { Output } from "#services/Output"

export const ensurePythonEnv = Effect.fn("PythonEnv.ensurePythonEnv")(function* (
  home: string,
  segments: readonly string[],
  timeoutMs: number,
) {
  const path = yield* Path.Path
  const proc = yield* Proc
  const output = yield* Output
  const venvDir = path.join(home, ...segments)
  const python =
    path.sep === "\\" ? path.join(venvDir, "Scripts", "python.exe") : path.join(venvDir, "bin", "python")
  const existing = yield* proc.run([python, "--version"], { timeoutMs: 10_000 })
  if (processSucceeded(existing)) {
    return
  }
  if (!(yield* proc.commandExists("uv"))) {
    yield* output.warn("uv not found; skipping python-env bootstrap.")
    return
  }
  const options = { timeoutMs }
  const install = yield* proc.run(["uv", "python", "install"], options)
  if (!processSucceeded(install)) {
    yield* output.warn("uv python install failed; skipping.")
    return
  }
  const find = yield* proc.run(["uv", "python", "find"], options)
  if (!processSucceeded(find)) {
    yield* output.warn("uv python find failed; skipping.")
    return
  }
  const latest = Str.trim(find.stdout)
  if (latest === "") {
    yield* output.warn("uv python find returned empty; skipping.")
    return
  }
  const venv = yield* proc.run(["uv", "venv", "--clear", "--python", latest, venvDir], options)
  if (!processSucceeded(venv)) {
    yield* output.warn("failed to create python-env")
  }
})
