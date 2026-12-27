import { dlopen, FFIType } from "bun:ffi"
import { afterAll, test as bunTest, expect } from "bun:test"
import {
  chmodSync,
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { homedir, tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { Array as Arr, String as Str } from "effect"

const syncRoot = fileURLToPath(new URL("../..", import.meta.url))
// Each test owns a distinct home and port. Wait for all concurrent users before teardown.
const test = bunTest.concurrent
const cleanup = new AsyncDisposableStack()
afterAll(() => cleanup.disposeAsync())

const put = (file: string, content: string, mode?: number) => {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, content)
  if (mode !== undefined) {
    chmodSync(file, mode)
  }
}

const homeFixture = () => {
  const home = mkdtempSync(path.join(tmpdir(), "sync-integration-"))
  cleanup.defer(() => {
    rmSync(home, { recursive: true, force: true })
  })
  // Only the test's sync process can own this fresh cache. The platform suite scans the full host.
  if (process.platform === "darwin") {
    put(path.join(home, "bin/lsof"), '#!/bin/sh\nexec /usr/sbin/lsof "$@" -p "$PPID"\n', 0o755)
  }
  return home
}

// Each fixture home's local stand-in for github.com release downloads.
const githubUrls = new Map<string, string>()

const environment = (home: string) => ({
  ...process.env,
  ...(githubUrls.has(home) ? { AGENTS_SYNC_GITHUB_URL: githubUrls.get(home) } : {}),
  HOME: home,
  BUN_INSTALL_CACHE_DIR: process.env["BUN_INSTALL_CACHE_DIR"] ?? path.join(homedir(), ".bun/install/cache"),
  XDG_CACHE_HOME: path.join(home, ".cache"),
  PATH: `${path.join(home, "bin")}:${process.env["PATH"] ?? ""}`,
  npm_config_offline: "true",
  npm_config_audit: "false",
  npm_config_fund: "false",
})

const run = async (home: string, args: string[], executable = process.execPath) => {
  const cmd =
    executable === process.execPath ? [executable, "run", "src/main.ts", ...args] : [executable, ...args]
  const child = Bun.spawn(cmd, {
    cwd: syncRoot,
    env: environment(home),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  return { stdout, stderr, exitCode }
}

const seedCache = (home: string, script: string) => {
  const key = Str.slice(0, 16)(new Bun.CryptoHasher("sha256").update("mcporter").digest("hex"))
  const root = path.join(home, ".cache/npm-tools/mcporter/packages", key)
  const version = path.join(root, "versions/1.0.0")
  put(path.join(version, "node_modules/mcporter/package.json"), '{"name":"mcporter","version":"1.0.0"}')
  put(path.join(version, "node_modules/.bin/mcporter"), script, 0o755)
  symlinkSync("versions/1.0.0", path.join(root, "current"))
}

const fixture = () => {
  const home = homeFixture()
  // Keep package resolution and installation local, including in the compiled runtime.
  put(
    path.join(home, "bin/npm"),
    `#!/bin/sh
set -eu
case "$1" in
  config) exit 1 ;;
  view)
    echo "$2" >> "$HOME/lookups"
    if [ "$2" = '@openai/codex@latest' ] && [ -f "$HOME/offline" ]; then exit 1; fi
    cat "$HOME/latest" ;;
  install)
    root="$3/node_modules"
    for spec do :; done
    name="\${spec%@*}"
    bin="\${name##*/}"
    if [ "$name" = '@getpaseo/cli' ]; then bin=paseo; fi
    mkdir -p "$root/$name" "$root/.bin"
    printf '{"name":"%s","version":"%s"}' "$name" "\${spec##*@}" > "$root/$name/package.json"
    printf '#!/bin/sh\\necho %s\\n' "\${spec##*@}" > "$root/.bin/$bin"
    chmod +x "$root/.bin/$bin" ;;
  *) exit 1 ;;
esac
`,
    0o755,
  )
  put(path.join(home, "latest"), "1.0.0")
  // Serve Codex releases like GitHub: the latest-release redirect, a checksum file, and a package
  // archive whose `bin/codex` prints the release version. Archives embed timestamps, so each version
  // is built once to keep its checksum and download identical.
  const codexPackages = new Map<string, Buffer>()
  const codexPackage = (version: string) => {
    const built = codexPackages.get(version)
    if (built !== undefined) {
      return built
    }
    const root = mkdtempSync(path.join(home, "codex-package-"))
    put(path.join(root, "bin/codex"), `#!/bin/sh\necho ${version}\n`, 0o755)
    const archive = `${root}.tar.gz`
    expect(Bun.spawnSync(["tar", "-czf", archive, "-C", root, "."]).exitCode).toBe(0)
    const bytes = readFileSync(archive)
    codexPackages.set(version, bytes)
    return bytes
  }
  const codex = "/openai/codex/releases"
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) => {
      const { pathname } = new URL(request.url)
      if (pathname === "/v1/models") {
        return Response.json({ data: [{ id: "fixture" }] })
      }
      if (pathname === `${codex}/latest`) {
        writeFileSync(path.join(home, "lookups"), "@openai/codex@latest\n", { flag: "a" })
        if (existsSync(path.join(home, "offline"))) {
          return new Response("offline", { status: 503 })
        }
        const tag = `rust-v${Str.trim(readFileSync(path.join(home, "latest"), "utf8"))}`
        return new Response(null, { status: 302, headers: { location: `${codex}/tag/${tag}` } })
      }
      const download = /^\/openai\/codex\/releases\/download\/rust-v([^/]+)\/(.+)$/u.exec(pathname)
      if (download?.[1] !== undefined && download[2] !== undefined) {
        const archive = codexPackage(download[1])
        if (download[2] === "codex-package_SHA256SUMS") {
          const sha = new Bun.CryptoHasher("sha256").update(archive).digest("hex")
          const targets = ["aarch64-apple-darwin", "x86_64-unknown-linux-musl", "aarch64-unknown-linux-musl"]
          let sums = ""
          for (const target of targets) {
            sums += `${sha}  codex-package-${target}.tar.gz\n`
          }
          return new Response(sums)
        }
        return new Response(archive)
      }
      return new Response("not found", { status: 404 })
    },
  })
  cleanup.defer(() => server.stop(true))
  githubUrls.set(home, server.url.origin)
  const ssot = path.join(home, "src/agents")
  put(path.join(ssot, "agents.toml"), `[gateway]\nbase_url = "http://127.0.0.1:${server.port}/v1"\n`)
  put(path.join(ssot, "HARNESS.md"), "agent-instructions\n")
  put(path.join(ssot, "skills/current/example/SKILL.md"), "skill-content\n")
  put(path.join(ssot, "harnesses/codex/custom.txt"), "managed-content\n")
  put(path.join(ssot, "tools/mcporter/mcporter.jsonc"), "{}\n")
  cpSync(
    path.join(syncRoot, "test/fixtures/summarize-config.json"),
    path.join(ssot, "tools/summarize/config.json"),
  )
  const source = path.join(ssot, "sync")
  mkdirSync(source, { recursive: true })
  cpSync(path.join(syncRoot, "src"), path.join(source, "src"), { recursive: true })
  cpSync(path.join(syncRoot, "package.json"), path.join(source, "package.json"))
  cpSync(path.join(syncRoot, "bun.lock"), path.join(source, "bun.lock"))
  return { home, ssot }
}

test("help and invalid command are handled at the process boundary", async () => {
  const home = homeFixture()
  mkdirSync(path.join(home, "src/agents/.env"), { recursive: true })
  const helps = await Promise.all(
    Arr.map([["--help"], ["launch", "--help"], ["job", "--help"]], (args) => run(home, args)),
  )
  for (const result of helps) {
    expect(result.exitCode).toBe(0)
    expect(Str.toLowerCase(result.stdout)).toContain("usage")
  }
  const invalid = await run(home, ["not-a-command"])
  expect(invalid.exitCode).toBe(2)
  expect(invalid.stderr.length).toBeGreaterThan(0)
  const agent = await run(home, ["agent"])
  expect(agent.exitCode, agent.stderr).toBe(0)
  expect(agent.stdout).toContain(path.join(home, "src/agents"))
})

test("startup failures produce one diagnostic on stderr, not a runtime stack on stdout", async () => {
  const home = homeFixture()
  const env = path.join(home, "src/agents/.env")
  mkdirSync(env, { recursive: true })
  expect(await run(home, [])).toEqual({
    exitCode: 1,
    stdout: "",
    stderr: `sync: failed to read root environment file ${env}\n`,
  })
})

test("lock errors identify the failing operation and path", async () => {
  const home = homeFixture()
  put(path.join(home, ".local"), "not a directory")
  const result = await run(home, [])
  expect(result.exitCode).toBe(1)
  expect(result.stderr).toContain(`sync: mkdir ${path.join(home, ".local/share/agents/sync-managed")}`)
})

test("cache cleanup refuses to run npm when launcher locks cannot be enumerated", async () => {
  const home = homeFixture()
  mkdirSync(path.join(home, ".npm/_cacache"), { recursive: true })
  mkdirSync(path.join(home, ".cache"))
  symlinkSync("npm-tools", path.join(home, ".cache/npm-tools"))
  put(path.join(home, "bin/npm"), '#!/bin/sh\ntouch "$HOME/cleaned"\n', 0o755)
  const result = await run(home, ["job", "npm-cache-clean"])
  expect(result.exitCode).toBe(1)
  expect(result.stderr).toContain("npm-tools")
  expect(existsSync(path.join(home, "cleaned"))).toBe(false)
})

test("interrupting a running sync cancels the installer and cleans its stage", async () => {
  const { home } = fixture()
  // The installer signals its parent only once it is running inside the staged release.
  put(
    path.join(home, "bin/bun"),
    '#!/bin/sh\necho $$ > "$HOME/installer.pid"\nkill -TERM "$PPID"\nexec sleep 30\n',
    0o755,
  )
  const result = await run(home, [])
  expect(result.exitCode).toBe(130)
  const pid = Number(readFileSync(path.join(home, "installer.pid"), "utf8"))
  expect(() => process.kill(pid, 0)).toThrow()
  expect(readdirSync(path.join(home, ".local/share/agents/sync-releases"))).toEqual([])
}, 20_000)

test.each(["codex", "missing-target"])(
  "broken harness link to %s cannot retire managed files",
  async (target) => {
    const { home, ssot } = fixture()
    const managed = path.join(home, ".codex/owned.txt")
    put(managed, "keep me")
    put(path.join(home, ".local/share/agents/sync-managed/codex.json"), '["owned.txt"]')
    const source = path.join(ssot, "harnesses/codex")
    rmSync(source, { recursive: true })
    symlinkSync(target, source)
    const result = await run(home, [])
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain(source)
    expect(readFileSync(managed, "utf8")).toBe("keep me")
  },
  180_000,
)

test("an invalid runtime pointer stops sync before stale entries are removed", async () => {
  const { home } = fixture()
  const current = path.join(home, ".local/share/agents/sync-current")
  put(current, "not a link")
  const managed = path.join(home, ".codex/owned.txt")
  put(managed, "keep me")
  put(path.join(home, ".local/share/agents/sync-managed/codex.json"), '["owned.txt"]')
  const result = await run(home, [])
  expect(result.exitCode).toBe(1)
  expect(result.stderr).toContain(current)
  expect(readFileSync(managed, "utf8")).toBe("keep me")
})

test("a missing required config fails before cleanup can remove local settings", async () => {
  const { home, ssot } = fixture()
  mkdirSync(path.join(ssot, "harnesses/devin"))
  const config = path.join(home, ".config/devin/config.json")
  put(config, '{"devin":"local"}')
  put(path.join(home, ".local/share/agents/sync-managed/devin.json"), '["config.json"]')
  const result = await run(home, [])
  expect(result.exitCode).toBe(1)
  expect(result.stderr).toContain(path.join(ssot, "harnesses/devin/config.json"))
  expect(readFileSync(config, "utf8")).toBe('{"devin":"local"}')
}, 180_000)

test("update reports an unreadable Git revision instead of claiming success", async () => {
  const home = homeFixture()
  put(
    path.join(home, "bin/git"),
    `#!/bin/sh
case "$3" in
  symbolic-ref) echo main ;;
  rev-parse) echo "bad revision" >&2; exit 128 ;;
esac
`,
    0o755,
  )
  const result = await run(home, ["update"])
  expect(result.exitCode).toBe(1)
  expect(result.stderr).toContain("bad revision")
  expect(existsSync(path.join(home, ".local/share/agents/sync-managed/update.json"))).toBe(false)
})

test("update reconciles newly pulled harnesses before marking the commit synced", async () => {
  const { home, ssot } = fixture()
  const origin = path.join(home, "origin")
  const git = (cwd: string, ...args: string[]) => {
    const result = Bun.spawnSync(
      ["git", "-c", "user.name=test", "-c", "user.email=test@example.org", ...args],
      {
        cwd,
        env: environment(home),
      },
    )
    if (result.exitCode !== 0) {
      throw new Error(result.stderr.toString())
    }
    return Str.trim(result.stdout.toString())
  }
  git(ssot, "init", "-b", "main")
  git(ssot, "add", ".")
  git(ssot, "commit", "-m", "base")
  git(ssot, "clone", ssot, origin)
  git(ssot, "remote", "add", "origin", origin)
  const initial = await run(home, [])
  expect(initial.exitCode).toBe(0)
  const lookups = path.join(home, "lookups")
  put(lookups, "")
  put(path.join(origin, "harnesses/claude/new.txt"), "new content")
  git(origin, "add", ".")
  git(origin, "commit", "-m", "enable harness")
  const head = git(origin, "rev-parse", "HEAD")
  const result = await run(home, ["update"])
  expect(result.exitCode).toBe(0)
  const state = path.join(home, ".local/share/agents/sync-managed/update.json")
  expect(readFileSync(state, "utf8")).toContain(head)
  expect(readFileSync(lookups, "utf8")).toBe("")
  expect(readFileSync(path.join(home, ".claude/new.txt"), "utf8")).toBe("new content")
  put(path.join(origin, "agents.toml"), "not valid =")
  git(origin, "commit", "-am", "invalid settings")
  const failed = await run(home, ["update"])
  expect(failed.exitCode).toBe(1)
  expect(failed.stderr).toContain("parse agents settings")
  expect(readFileSync(state, "utf8")).toContain(head)
}, 180_000)

test("cold launch handoff prepares only the requested package", async () => {
  const { home } = fixture()
  const runtime = path.join(home, ".local/share/agents")
  mkdirSync(runtime, { recursive: true })
  symlinkSync("sync-releases/old", path.join(runtime, "sync-current"))
  const result = await run(home, ["launch", "codex", "--", "--version"])
  expect(result.exitCode).toBe(0)
  expect(result.stderr).toContain("sync runtime changed")
  expect(result.stdout).toBe("1.0.0\n")
  expect(readFileSync(path.join(home, "lookups"), "utf8")).toBe("@openai/codex@latest\n")
}, 180_000)

test("manual sync applies local edits and refreshes once across runtime handoff", async () => {
  const { home, ssot } = fixture()
  const first = await run(home, [])
  expect(first.exitCode).toBe(0)
  expect(first.stdout).toContain("harnesses and tools are up to date")
  expect(readFileSync(path.join(home, "lookups"), "utf8")).toContain("@openai/codex@latest")
  const wrapper = path.join(home, ".local/bin/codex")
  expect(await run(home, ["--version"], wrapper)).toMatchObject({ exitCode: 0, stdout: "1.0.0\n" })
  put(path.join(home, "latest"), "2.0.0")
  put(path.join(ssot, "sync/src/revision.ts"), "export {}")
  put(path.join(ssot, "harnesses/codex/custom.txt"), "local edit")
  const second = await run(home, ["sync"])
  expect(second.exitCode).toBe(0)
  expect(second.stderr).toContain("sync runtime changed")
  expect(readFileSync(path.join(home, ".codex/custom.txt"), "utf8")).toBe("local edit")
  expect(await run(home, ["--version"], wrapper)).toMatchObject({ exitCode: 0, stdout: "2.0.0\n" })
  const lookups = Str.split(readFileSync(path.join(home, "lookups"), "utf8"), "\n")
  expect(Arr.filter((name) => name === "@openai/codex@latest")(lookups)).toHaveLength(2)
  put(path.join(home, "offline"), "")
  put(path.join(ssot, "HARNESS.md"), "new instructions")
  const failed = await run(home, [])
  expect(failed.exitCode).toBe(1)
  expect(failed.stderr).toContain("refresh-packages: codex:")
  expect(failed.stdout).not.toContain("up to date")
  expect(readFileSync(path.join(home, ".codex/AGENTS.md"), "utf8")).toBe("new instructions")
  expect(await run(home, ["--version"], wrapper)).toMatchObject({ exitCode: 0, stdout: "2.0.0\n" })
}, 180_000)

test("sync publishes an idempotent release, cleans owned entries and preserves user files", async () => {
  const { home, ssot } = fixture()
  const userFile = path.join(home, ".codex/user.txt")
  put(userFile, "user-content\n")
  const first = await run(home, [])
  expect(first.exitCode).toBe(0)
  const instruction = path.join(home, ".codex/AGENTS.md")
  const managed = path.join(home, ".codex/custom.txt")
  const wrapper = path.join(home, ".local/bin/codex")
  const release = path.join(home, ".local/share/agents/sync-current/sync")
  expect(readFileSync(instruction, "utf8")).toBe("agent-instructions\n")
  expect(readFileSync(managed, "utf8")).toBe("managed-content\n")
  expect(readFileSync(path.join(home, ".codex/skills/example/SKILL.md"), "utf8")).toBe("skill-content\n")
  expect(readFileSync(wrapper, "utf8")).toContain("agents-managed-wrapper:v1")
  const initial = statSync(instruction)
  const current = readlinkSync(path.join(home, ".local/share/agents/sync-current"))
  const second = await run(home, [])
  expect(second.exitCode).toBe(0)
  expect(readlinkSync(path.join(home, ".local/share/agents/sync-current"))).toBe(current)
  expect(statSync(instruction).ino).toBe(initial.ino)
  expect(statSync(instruction).mtimeMs).toBe(initial.mtimeMs)
  rmSync(path.join(ssot, "harnesses/codex/custom.txt"))
  const third = await run(home, [])
  expect(third.exitCode).toBe(0)
  expect(existsSync(managed)).toBe(false)
  expect(readFileSync(userFile, "utf8")).toBe("user-content\n")
  const compiledHelp = await run(home, ["--help"], release)
  expect(compiledHelp.exitCode).toBe(0)
  expect(Str.toLowerCase(compiledHelp.stdout)).toContain("usage")
  rmSync(path.join(home, ".cache/npm-tools/mcporter"), { recursive: true })
  seedCache(home, '#!/bin/sh\nprintf "compiled:<%s>\\n" "$@"\nexit 7\n')
  const compiledLaunch = await run(home, ["launch", "mcporter", "--", "hello world"], release)
  expect(compiledLaunch.exitCode).toBe(7)
  expect(compiledLaunch.stdout).toContain("hello world")
}, 180_000)

test("cached launch does not depend on unrelated harness discovery", async () => {
  const home = homeFixture()
  const harnesses = path.join(home, "src/agents/harnesses")
  mkdirSync(harnesses, { recursive: true })
  symlinkSync("codex", path.join(harnesses, "codex"))
  seedCache(home, "#!/bin/sh\nexit 7\n")
  expect(await run(home, ["launch", "mcporter"])).toEqual({ exitCode: 7, stdout: "", stderr: "" })
})

test("cached launch replaces the process, preserves PID, arguments and exit status", async () => {
  const home = homeFixture()
  seedCache(home, '#!/bin/sh\nprintf "pid=%s\\n" "$$"\nprintf "arg=<%s>\\n" "$@"\nexit 7\n')
  const child = Bun.spawn(
    [process.execPath, "run", "src/main.ts", "launch", "mcporter", "--", "hello world", "--flag"],
    { cwd: syncRoot, env: environment(home), stdin: "ignore", stdout: "pipe", stderr: "pipe" },
  )
  const [stdout, stderr, status] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  expect(status).toBe(7)
  expect(stdout).toContain(`pid=${child.pid}`)
  expect(stdout).toContain("arg=<hello world>")
  expect(stdout).toContain("arg=<--flag>")
  expect(stderr).not.toContain("launch failed")
})

test.each(["missing", "invalid"])(
  "cold launch forwards the tool exit status with %s settings",
  async (settings) => {
    const home = homeFixture()
    if (settings === "invalid") {
      put(path.join(home, "src/agents/agents.toml"), "not valid =")
    }
    put(
      path.join(home, "bin/npm"),
      `#!/bin/sh
case "$1" in
  view) echo 1.0.0 ;;
  install)
    shift
    while [ "$1" != "--prefix" ]; do shift; done
    prefix="$2"
    mkdir -p "$prefix/node_modules/mcporter" "$prefix/node_modules/.bin"
    printf '%s\\n' '{"name":"mcporter","version":"1.0.0"}' > "$prefix/node_modules/mcporter/package.json"
    printf '%s\\n' '#!/bin/sh' 'if [ "$1" = "--version" ]; then echo 1.0.0; exit 0; fi' 'printf "cold:<%s>\\n" "$@"' 'exit 9' > "$prefix/node_modules/.bin/mcporter"
    chmod +x "$prefix/node_modules/.bin/mcporter" ;;
  *) exit 1 ;;
esac
`,
      0o755,
    )
    const result = await run(home, ["launch", "mcporter", "--", "cold arg"])
    expect(result.exitCode).toBe(9)
    expect(result.stdout).toContain("cold:<cold arg>")
    if (settings === "invalid") {
      expect(result.stderr).toContain("sync: warning:")
      expect(result.stderr).toContain("parse agents settings")
    }
  },
)

test("a held sync lock skips reconciliation and is released on exit", async () => {
  const { home } = fixture()
  const state = path.join(home, ".local/share/agents/sync-managed")
  mkdirSync(state, { recursive: true })
  const fd = openSync(path.join(state, "sync.lock"), "w")
  const library = dlopen(process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6", {
    flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
  })
  try {
    expect(library.symbols.flock(fd, 2 | 4)).toBe(0)
    const contended = await run(home, [])
    expect(contended.exitCode).toBe(1)
    expect(existsSync(path.join(home, "lookups"))).toBe(false)
    expect(await run(home, ["update"])).toEqual({ exitCode: 0, stdout: "", stderr: "" })
    expect(contended.stderr).toContain("already running")
    expect(existsSync(path.join(home, ".codex/AGENTS.md"))).toBe(false)
  } finally {
    closeSync(fd)
    library.close()
  }
  const released = await run(home, [])
  expect(released.exitCode).toBe(0)
  expect(readFileSync(path.join(home, ".codex/AGENTS.md"), "utf8")).toBe("agent-instructions\n")
}, 180_000)

test("SIGTERM sent to the launch PID reaches the cached tool", async () => {
  const home = homeFixture()
  seedCache(home, '#!/bin/sh\ntrap "exit 143" TERM\necho ready\nwhile :; do sleep 0.1; done\n')
  const child = Bun.spawn([process.execPath, "run", "src/main.ts", "launch", "mcporter"], {
    cwd: syncRoot,
    env: environment(home),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
  })
  try {
    const reader = child.stdout.getReader()
    const first = await reader.read()
    expect(new TextDecoder().decode(first.value)).toContain("ready")
    reader.releaseLock()
    child.kill("SIGTERM")
    expect(await child.exited).toBe(143)
  } finally {
    child.kill("SIGKILL")
    await child.exited
  }
}, 20_000)

test("the launched tool inherits default SIGPIPE and SIGXFSZ dispositions", async () => {
  const home = homeFixture()
  seedCache(
    home,
    "#!/usr/bin/env perl\nprint 'PIPE=', ($SIG{PIPE} // 'DEFAULT'), ' XFSZ=', ($SIG{XFSZ} // 'DEFAULT'), \"\\n\";\n",
  )
  const result = await run(home, ["launch", "mcporter"])
  expect(result.stdout).toBe("PIPE=DEFAULT XFSZ=DEFAULT\n")
})

test("the launched tool inherits blocking stdio and can fill a slow pipe", async () => {
  const home = homeFixture()
  seedCache(
    home,
    `#!/usr/bin/env perl
use Fcntl;
for my $fh (*STDIN, *STDOUT, *STDERR) {
  my $flags = fcntl($fh, F_GETFL, 0);
  print STDERR "nonblocking fd ", fileno($fh), "\\n" if defined $flags && ($flags & O_NONBLOCK);
}
my $chunk = "x" x 65536;
for (1 .. 16) {
  my $off = 0;
  while ($off < length $chunk) {
    my $n = syswrite(STDOUT, $chunk, length($chunk) - $off, $off);
    die "write failed: $!\\n" unless defined $n;
    $off += $n;
  }
}
`,
  )
  const child = Bun.spawn([process.execPath, "run", "src/main.ts", "launch", "mcporter"], {
    cwd: syncRoot,
    env: environment(home),
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  })
  await Bun.sleep(1000)
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).arrayBuffer(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  expect(stderr).toBe("")
  expect(stdout.byteLength).toBe(1024 * 1024)
  expect(exitCode).toBe(0)
}, 20_000)
