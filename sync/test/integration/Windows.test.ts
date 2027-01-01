import { expect, test } from "bun:test"
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { homedir, tmpdir } from "node:os"
import path from "node:path"

import { BunServices } from "@effect/platform-bun"
import { Effect, Layer, Option, String as Str } from "effect"

import type { StaticRelease } from "#domain/HarnessAdapters"
import { prepareStaticRelease } from "#packages/StaticRelease"
import { PosixLayer } from "#platform/Host"
import { LinksPosix } from "#platform/Links"
import { LockPosix } from "#platform/Lock"
import { Proc, ProcLive } from "#platform/Proc"
import { RunningExecutables } from "#platform/RunningExecutables"
import { Http, HttpError } from "#services/Http"
import { Output } from "#services/Output"

const syncRoot = path.resolve(import.meta.dir, "../..")
const fileId = (file: string) => statSync(file, { bigint: true }).ino

// Exercise the real Windows npm, compiler, junctions and cmd.exe. Only the registry and gateway are local.
test.if(process.platform === "win32")(
  "Windows sync installs, switches releases and launches offline",
  async () => {
    const home = mkdtempSync(path.join(tmpdir(), "sync home "))
    const source = path.join(home, "src/agents")
    const runtime = path.join(home, ".local/share/agents/sync-current")
    const put = (name: string, text: string) => {
      const file = path.join(source, name)
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, text)
    }
    // Codex installs as a GitHub release package; compile its executable once.
    const codexSource = path.join(home, "codex.ts")
    writeFileSync(
      codexSource,
      `const [mode] = process.argv.slice(2)
      if (mode === "--version") console.log("1.0.0")
      else if (mode === "hold") {
        console.log(process.pid, process.env.SYNC_TEST_SHARED)
        setTimeout(() => {}, 60_000)
      } else if (mode === "stdin") console.log((await Bun.stdin.text()).toUpperCase())
      else { console.log(JSON.stringify(process.argv.slice(2))); process.exit(7) }`,
    )
    const codexExe = path.join(home, "codex.exe")
    const compiled = Bun.spawnSync([
      process.execPath,
      "build",
      "--compile",
      codexSource,
      "--outfile",
      codexExe,
    ])
    expect(compiled.exitCode, compiled.stderr.toString()).toBe(0)
    const codexPackage = await new Bun.Archive(
      { "bin/codex.exe": readFileSync(codexExe) },
      { compress: "gzip" },
    ).bytes()
    const codexSha = new Bun.CryptoHasher("sha256").update(codexPackage).digest("hex")
    const codexAsset = "codex-package-x86_64-pc-windows-msvc.tar.gz"
    const bins: Record<string, string> = {
      "@getpaseo/cli": "paseo",
      mcporter: "mcporter",
      "@steipete/summarize": "summarize",
    }
    const registry = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const url = new URL(request.url)
        if (url.pathname === "/v1/models") {
          return Response.json({ data: [{ id: "local" }] })
        }
        if (url.pathname === "/openai/codex/releases/latest") {
          return new Response(null, {
            status: 302,
            headers: { location: "/openai/codex/releases/tag/rust-v1.0.0" },
          })
        }
        if (url.pathname === "/openai/codex/releases/download/rust-v1.0.0/codex-package_SHA256SUMS") {
          return new Response(`${codexSha}  ${codexAsset}\n`)
        }
        if (url.pathname === `/openai/codex/releases/download/rust-v1.0.0/${codexAsset}`) {
          return new Response(codexPackage)
        }
        const name = Str.replace(/(?:\/latest|\.tgz)$/u, "")(decodeURIComponent(Str.slice(1)(url.pathname)))
        const bin = bins[name]
        if (bin === undefined) {
          return new Response(null, { status: 404 })
        }
        const pkg = { name, version: "1.0.0", bin: { [bin]: "cli.js" } }
        if (Str.endsWith(".tgz")(url.pathname)) {
          const archive = new Bun.Archive(
            {
              "package/package.json": `{"name":"${name}","version":"1.0.0","bin":{"${bin}":"cli.js"}}`,
              "package/cli.js": `#!/usr/bin/env node\nif(process.argv[2]==="--version") console.log("1.0.0"); else { console.log(JSON.stringify(process.argv.slice(2))); process.exit(7) }`,
            },
            { compress: "gzip" },
          )
          return new Response(await archive.bytes())
        }
        if (Str.endsWith("/latest")(url.pathname)) {
          return Response.json(pkg)
        }
        const dist = { tarball: `${url.origin}/${encodeURIComponent(name)}.tgz` }
        return Response.json({
          name,
          "dist-tags": { latest: pkg.version },
          versions: { [pkg.version]: { ...pkg, dist } },
        })
      },
    })
    const env = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      XDG_CACHE_HOME: path.join(home, ".cache"),
      BUN_INSTALL_CACHE_DIR:
        process.env["BUN_INSTALL_CACHE_DIR"] ?? path.join(homedir(), ".bun/install/cache"),
      npm_config_cache: path.join(home, "npm-cache"),
      // Only npm should use the fixture registry, not Bun's frozen runtime install.
      BUN_CONFIG_REGISTRY: process.env["BUN_CONFIG_REGISTRY"] ?? "https://registry.npmjs.org",
      npm_config_registry: registry.url.href,
      npm_config_fetch_retries: "0",
      AGENTS_SYNC_GITHUB_URL: registry.url.origin,
    }
    const run = async (...cmd: string[]) => {
      const child = Bun.spawn(cmd, { cwd: home, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" })
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ])
      return { stdout, stderr, exitCode }
    }
    try {
      put("agents.toml", `[gateway]\nbase_url = "${registry.url.href}v1"\n`)
      put("HARNESS.md", "instructions")
      put("skills/current/example/SKILL.md", "skill")
      put("harnesses/codex/custom.txt", "managed")
      put("tools/mcporter/mcporter.jsonc", "{}")
      put(
        "tools/summarize/config.json",
        readFileSync(path.join(syncRoot, "test/fixtures/summarize-config.json"), "utf8"),
      )
      for (const input of ["src", "package.json", "bun.lock"]) {
        cpSync(path.join(syncRoot, input), path.join(source, "sync", input), { recursive: true })
      }
      const bin = path.join(home, ".local/bin")
      const launcher = path.join(bin, "codex.exe")
      const conflict = path.join(bin, "summarize.exe")
      const previous = path.join(bin, "codex.cmd")
      const state = path.join(home, ".local/share/agents/sync-managed/wrappers.json")
      mkdirSync(bin, { recursive: true })
      mkdirSync(path.dirname(state), { recursive: true })
      writeFileSync(previous, "@echo off\r\nrem agents-managed-wrapper:v1\r\n")
      writeFileSync(
        state,
        `{"version":1,"entries":["${Str.replaceAll(path.sep, String.raw`\\`)(previous)}"]}`,
      )
      writeFileSync(conflict, "user program")
      put(".env", "SYNC_TEST_SHARED=shared\n")
      const sync = [process.execPath, "run", path.join(syncRoot, "src/main.ts")]
      const first = await run(...sync)
      expect(first.exitCode, first.stderr).toBe(0)
      expect(readFileSync(path.join(home, ".codex/skills/example/SKILL.md"), "utf8")).toBe("skill")
      expect(existsSync(previous)).toBe(false)
      expect(first.stderr).toContain(`preserving unmanaged wrapper conflict: ${conflict}`)
      expect(readFileSync(conflict, "utf8")).toBe("user program")
      expect(fileId(launcher)).toBe(fileId(path.join(runtime, "sync.exe")))
      const session = Bun.spawn([launcher, "hold"], { cwd: home, env, stdin: "ignore", stdout: "pipe" })
      const greeting = await session.stdout.getReader().read()
      const [pid, shared] = Str.split(Str.trim(new TextDecoder().decode(greeting.value)), " ")
      expect(shared).toBe("shared")
      const isAlive = () => {
        try {
          return process.kill(Number(pid), 0)
        } catch {
          return false
        }
      }
      const initial = realpathSync(runtime)
      put("sync/src/revision.ts", "export {}")
      rmSync(path.join(source, "harnesses/codex/custom.txt"))
      const next = await run(...sync)
      expect(next.exitCode, next.stderr).toBe(0)
      expect(next.stderr).toContain("sync runtime changed")
      expect(realpathSync(runtime)).not.toBe(initial)
      expect(existsSync(path.join(home, ".codex/custom.txt"))).toBe(false)
      // The running session keeps the old runtime; the launcher already points at the new one.
      expect(fileId(launcher)).toBe(fileId(path.join(runtime, "sync.exe")))
      expect(isAlive()).toBe(true)
      session.kill()
      await session.exited
      await Effect.runPromise(
        Effect.gen(function* () {
          while (isAlive()) {
            yield* Effect.sleep("50 millis")
          }
        }).pipe(Effect.timeout("5 seconds")),
      )
      const piped = Bun.spawnSync([launcher, "stdin"], { cwd: home, env, stdin: Buffer.from("from stdin") })
      expect(Str.trim(piped.stdout.toString())).toBe("FROM STDIN")
      const harness = path.join(source, "harnesses/codex")
      renameSync(harness, path.join(home, "disabled-codex"))
      const disabled = await run(...sync)
      expect(disabled.exitCode, disabled.stderr).toBe(0)
      expect(existsSync(launcher)).toBe(false)
      renameSync(path.join(home, "disabled-codex"), harness)
      const enabled = await run(...sync)
      expect(enabled.exitCode, enabled.stderr).toBe(0)
      renameSync(source, `${source}-offline`)
      await registry.stop(true)
      const launches = await Promise.all([
        run("cmd.exe", "/d", "/c", String.raw`.local\bin\codex`, "hello world", "--flag"),
        run(
          "powershell.exe",
          "-NoProfile",
          "-Command",
          String.raw`& .\.local\bin\codex 'hello world' --flag; exit $LASTEXITCODE`,
        ),
      ])
      for (const launch of launches) {
        expect(launch.exitCode, launch.stderr).toBe(7)
        expect(Str.trim(launch.stdout)).toBe('["hello world","--flag"]')
      }
    } finally {
      await registry.stop(true)
      rmSync(home, { recursive: true, force: true })
    }
  },
  180_000,
)

test.if(process.platform === "win32")(
  "installs a ZIP release with the system tar when PATH leads with another tar",
  async () => {
    const home = mkdtempSync(path.join(tmpdir(), "static-release-"))
    const system = path.join(process.env["SystemRoot"] ?? String.raw`C:\Windows`, "System32")
    const originalPath = process.env["PATH"] ?? ""
    try {
      // The system curl is a small executable that answers `--version`.
      copyFileSync(path.join(system, "curl.exe"), path.join(home, "tool.exe"))
      const archivePath = path.join(home, "tool.zip")
      const zip = Bun.spawnSync([
        path.join(system, "tar.exe"),
        "-a",
        "-cf",
        archivePath,
        "-C",
        home,
        "tool.exe",
      ])
      expect(zip.exitCode, zip.stderr.toString()).toBe(0)
      const archive = new Uint8Array(readFileSync(archivePath))
      expect(new TextDecoder().decode(archive.slice(0, 2))).toBe("PK")
      // Any other program named tar.exe fails to extract, as GNU tar does.
      const shadow = path.join(home, "shadow")
      mkdirSync(shadow)
      copyFileSync(path.join(system, "where.exe"), path.join(shadow, "tar.exe"))
      process.env["PATH"] = `${shadow}${path.delimiter}${originalPath}`
      const responses: Record<string, Uint8Array> = {
        "https://cdn.test/version.txt": new TextEncoder().encode("1.0.0"),
        "https://cdn.test/tool.sha256": new TextEncoder().encode(
          new Bun.CryptoHasher("sha256").update(archive).digest("hex"),
        ),
        "https://cdn.test/tool.zip": archive,
      }
      const release: StaticRelease = {
        source: {
          _tag: "Cdn",
          versionUrl: "https://cdn.test/version.txt",
          assetUrl: "https://cdn.test/{target}.zip",
          checksumUrl: "https://cdn.test/{target}.sha256",
        },
        installSegments: ["install"],
        executableSegments: ["tool"],
        tarRoot: null,
        targets: { "win32-x64": "tool" },
        manSegments: null,
        manDestSegments: null,
      }
      const noRunning: ReadonlySet<string> = new Set()
      const running = RunningExecutables.of({ get: Effect.succeedSome(noRunning) })
      const layer = Layer.mergeAll(
        BunServices.layer,
        PosixLayer,
        LinksPosix,
        LockPosix,
        ProcLive,
        Layer.succeed(
          Http,
          Http.of({
            getOk: (url) => {
              const body = responses[url]
              return body === undefined
                ? Effect.fail(HttpError.make({ url, message: "not found" }))
                : Effect.succeed(body)
            },
            redirectLocation: (url) => Effect.fail(HttpError.make({ url, message: "unexpected redirect" })),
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
        Layer.succeed(RunningExecutables, running),
      )
      const pathTar = await Effect.runPromise(
        Effect.gen(function* () {
          return yield* (yield* Proc).resolveExecutable("tar.exe")
        }).pipe(Effect.provide(ProcLive)),
      )
      expect(Option.getOrNull(pathTar)).toBe(path.join(shadow, "tar.exe"))
      const installed = await Effect.runPromise(
        prepareStaticRelease(release, home, 30_000).pipe(Effect.provide(layer)),
      )
      expect(installed).toBe(path.join(home, "install", "_versions", "1.0.0", "tool.exe"))
      expect(existsSync(installed)).toBe(true)
    } finally {
      process.env["PATH"] = originalPath
      rmSync(home, { recursive: true, force: true })
    }
  },
  60_000,
)

// Each process reports its own console, then starts the next one the way npm or git would.
const consoleProbe = `
import { dlopen } from "bun:ffi"
const kernel = dlopen("kernel32.dll", {
  GetConsoleCP: { args: [], returns: "u32" },
  GetConsoleWindow: { args: [], returns: "ptr" },
}).symbols
const user = dlopen("user32.dll", { IsWindowVisible: { args: ["ptr"], returns: "i32" } }).symbols
const handle = kernel.GetConsoleWindow()
const visible = handle !== null && user.IsWindowVisible(handle) !== 0
console.log(JSON.stringify({ console: kernel.GetConsoleCP() !== 0, visible }))
if (process.argv[2] === "parent") {
  const child = Bun.spawnSync([process.execPath, import.meta.path], { stdin: "ignore" })
  process.stdout.write(child.stdout)
  process.stderr.write(child.stderr)
}
`

test.if(process.platform === "win32")(
  "captured commands and their children open no console window",
  async () => {
    const root = mkdtempSync(path.join(tmpdir(), "sync-console-"))
    try {
      const probe = path.join(root, "probe.ts")
      writeFileSync(probe, consoleProbe)
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const proc = yield* Proc
          return yield* proc.run([process.execPath, probe, "parent"])
        }).pipe(Effect.provide(ProcLive)),
      )
      expect(result.exitCode, result.stderr).toBe(0)
      const hidden = '{"console":true,"visible":false}'
      expect(Str.split(Str.trim(result.stdout), /\r?\n/u)).toEqual([hidden, hidden])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  },
)

// The grandchild holds the captured pipes, so the run ends early only if the whole tree stops.
// It is detached because Bun otherwise stops it together with its parent, even without `taskkill /T`.
const treeProbe = `
if (process.argv[2] === "parent") {
  const child = Bun.spawn([process.execPath, import.meta.path, process.argv[3]], {
    detached: true,
    stdin: "ignore",
    stdout: "inherit",
    stderr: "inherit",
  })
  await child.exited
} else {
  console.log(process.pid)
  const chunk = "x".repeat(65536)
  while (process.argv[2] === "flood") await Bun.write(Bun.stdout, chunk)
  await Bun.sleep(60000)
}
`

test.if(process.platform === "win32").each(["sleep", "flood"])(
  "stops the whole process tree of a captured command: %s",
  async (mode) => {
    const root = mkdtempSync(path.join(tmpdir(), "sync-tree-"))
    try {
      const probe = path.join(root, "probe.ts")
      writeFileSync(probe, treeProbe)
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const proc = yield* Proc
          return yield* proc.run([process.execPath, probe, "parent", mode], { timeoutMs: 10_000 })
        }).pipe(Effect.provide(ProcLive)),
      )
      expect(result.timedOut).toBe(mode === "sleep")
      expect(result.outputLimited).toBe(mode === "flood")
      const pid = Number(Str.split(result.stdout, /\r?\n/u)[0])
      expect(pid).toBeGreaterThan(0)
      expect(() => process.kill(pid, 0)).toThrow()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  },
  30_000,
)
