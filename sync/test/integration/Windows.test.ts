import { expect, test } from "bun:test"
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { homedir, tmpdir } from "node:os"
import path from "node:path"

import { String as Str } from "effect"

const syncRoot = path.resolve(import.meta.dir, "../..")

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
      'if (process.argv[2] === "--version") console.log("1.0.0"); else { console.log(JSON.stringify(process.argv.slice(2))); process.exit(7) }',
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
      const sync = [process.execPath, "run", path.join(syncRoot, "src/main.ts")]
      const first = await run(...sync)
      expect(first.exitCode, first.stderr).toBe(0)
      expect(readFileSync(path.join(home, ".codex/skills/example/SKILL.md"), "utf8")).toBe("skill")
      const initial = realpathSync(runtime)
      put("sync/src/revision.ts", "export {}")
      rmSync(path.join(source, "harnesses/codex/custom.txt"))
      const next = await run(...sync)
      expect(next.exitCode, next.stderr).toBe(0)
      expect(next.stderr).toContain("sync runtime changed")
      expect(realpathSync(runtime)).not.toBe(initial)
      expect(existsSync(path.join(home, ".codex/custom.txt"))).toBe(false)
      renameSync(source, `${source}-offline`)
      await registry.stop(true)
      const launch = await run(
        "cmd.exe",
        "/d",
        "/c",
        String.raw`.local\bin\codex.cmd`,
        "hello world",
        "--flag",
      )
      expect(launch.exitCode, launch.stderr).toBe(7)
      expect(Str.trim(launch.stdout)).toBe('["hello world","--flag"]')
    } finally {
      await registry.stop(true)
      rmSync(home, { recursive: true, force: true })
    }
  },
  180_000,
)
