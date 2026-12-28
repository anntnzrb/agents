import { afterEach, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

import { BunServices } from "@effect/platform-bun"
import { Effect, Layer, Option, String as Str } from "effect"

import type { StaticRelease } from "#domain/HarnessAdapters"
import { currentStaticRelease, prepareStaticRelease, refreshStaticRelease } from "#packages/StaticRelease"
import { Host } from "#platform/Host"
import { LinksPosix } from "#platform/Links"
import { LockPosix } from "#platform/Lock"
import { ProcLive } from "#platform/Proc"
import { RunningExecutables } from "#platform/RunningExecutables"
import { Http, HttpError } from "#services/Http"
import { Output } from "#services/Output"

const noRunningExecutables: ReadonlySet<string> = new Set()
const runningLayer = Layer.succeed(
  RunningExecutables,
  RunningExecutables.of({ get: Effect.succeedSome(noRunningExecutables) }),
)

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})
const manifestUrl = "https://example.test/manifest"
const spec: StaticRelease = {
  source: { _tag: "Manifest", url: manifestUrl },
  installSegments: ["install"],
  executableSegments: ["bin", "tool"],
  tarRoot: null,
  targets: { "linux-x64": "linux" },
  manSegments: ["man"],
  manDestSegments: ["man"],
}

test("installs, rotates and reuses releases; failed refresh preserves current and preparation falls back", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "static-release-"))
  roots.push(home)
  const source = path.join(home, "source")
  mkdirSync(path.join(source, "bin"), { recursive: true })
  mkdirSync(path.join(source, "man"))
  writeFileSync(path.join(source, "bin", "tool"), "#!/bin/sh\n")
  chmodSync(path.join(source, "bin", "tool"), 0o755)
  writeFileSync(path.join(source, "man", "tool.1"), "manual")
  const archivePath = path.join(home, "bundle.tar.gz")
  const tar = Bun.spawnSync(["tar", "-czf", archivePath, "-C", source, "."])
  expect(tar.exitCode).toBe(0)
  const archive = readFileSync(archivePath)
  const sha = createHash("sha256").update(archive).digest("hex")
  let version = "1.0.0"
  let fail = false
  let downloads = 0
  const host = Host.of({
    platform: "linux",
    arch: "x64",
    home,
    cacheHome: home,
    uid: 1,
    pid: 1,
    env: {},
    now: Effect.succeed(0),
    isPidAlive: () => Effect.succeed(true),
  })
  const http = Http.of({
    redirectLocation: (url) => Effect.fail(HttpError.make({ url, message: "unexpected redirect lookup" })),
    getOk: (url) => {
      if (fail) {
        return Effect.fail(HttpError.make({ url, message: "offline" }))
      }
      if (url === manifestUrl) {
        return Effect.succeed(
          new TextEncoder().encode(
            `{"version":"${version}","platforms":{"linux":{"url":"https://example.test/archive","sha256":"${sha}"}}}`,
          ),
        )
      }
      downloads++
      return Effect.succeed(archive)
    },
  })
  const output = Output.of({
    write: () => Effect.void,
    writeError: () => Effect.void,
    err: () => Effect.void,
    warn: () => Effect.void,
  })
  const layer = Layer.mergeAll(
    BunServices.layer,
    LinksPosix,
    LockPosix,
    ProcLive,
    Layer.succeed(Host, host),
    Layer.succeed(Http, http),
    Layer.succeed(Output, output),
    runningLayer,
  )
  const prepare = () =>
    Effect.runPromise(prepareStaticRelease(spec, home, 10_000).pipe(Effect.provide(layer)))
  const first = await prepare()
  expect(first).toBe(path.join(home, "install/_versions/1.0.0/bin/tool"))
  expect(readFileSync(path.join(home, "install/_versions/1.0.0/distribution"), "utf8")).toBe("curl-bash\n")
  expect(readlinkSync(path.join(home, "man/tool.1"))).toBe(
    path.join(home, "install/_versions/current/man/tool.1"),
  )
  await prepare()
  expect(downloads).toBe(1)
  version = "2.0.0"
  const refreshed = await Effect.runPromise(
    refreshStaticRelease(spec, home, 10_000).pipe(Effect.provide(layer)),
  )
  expect(refreshed).toBe(true)
  expect(readlinkSync(path.join(home, "install/_versions/previous"))).toBe("1.0.0")
  fail = true
  const fallback = await prepare()
  expect(fallback).toBe(realpathSync(path.join(home, "install/_versions/2.0.0/bin/tool")))
  const failureResult = await Effect.runPromise(
    refreshStaticRelease(spec, home, 10_000).pipe(Effect.result, Effect.provide(layer)),
  )
  expect(failureResult._tag).toBe("Failure")
})

test("current cache rejects links outside a direct release version", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "static-release-"))
  roots.push(home)
  const versions = path.join(home, "install/_versions")
  mkdirSync(versions, { recursive: true })
  const outside = path.join(home, "outside")
  mkdirSync(path.join(outside, "bin"), { recursive: true })
  writeFileSync(path.join(outside, "bin/tool"), "bad", { mode: 0o755 })
  symlinkSync(outside, path.join(versions, "current"))
  const value = await Effect.runPromise(
    currentStaticRelease(spec, home).pipe(Effect.provide(BunServices.layer)),
  )
  expect(Option.isNone(value)).toBe(true)
})

test("current cache accepts prerelease versions allowed by release manifests", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "static-release-"))
  roots.push(home)
  const versions = path.join(home, "install/_versions")
  const versionRoot = path.join(versions, "1.0.0-rc.1")
  mkdirSync(path.join(versionRoot, "bin"), { recursive: true })
  writeFileSync(path.join(versionRoot, "bin/tool"), "#!/bin/sh\n", { mode: 0o755 })
  symlinkSync("1.0.0-rc.1", path.join(versions, "current"))
  const value = await Effect.runPromise(
    currentStaticRelease(spec, home).pipe(Effect.provide(BunServices.layer)),
  )
  expect(Option.isSome(value)).toBe(true)
  if (Option.isSome(value)) {
    expect(value.value).toBe(realpathSync(path.join(versionRoot, "bin/tool")))
  }
})

test("rejects an archive containing an escaping symbolic link", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "static-release-"))
  roots.push(home)
  const source = path.join(home, "source")
  mkdirSync(source)
  symlinkSync("../../outside", path.join(source, "escape"))
  const archivePath = path.join(home, "bad.tar.gz")
  const tar = Bun.spawnSync(["tar", "-czf", archivePath, "-C", source, "."])
  expect(tar.exitCode).toBe(0)
  const archive = readFileSync(archivePath)
  const sha256 = createHash("sha256").update(archive).digest("hex")
  const manifest = new TextEncoder().encode(
    `{"version":"1.0.0","platforms":{"linux":{"url":"archive","sha256":"${sha256}"}}}`,
  )
  const http = Http.of({
    getOk: (url) => Effect.succeed(url === manifestUrl ? manifest : archive),
    redirectLocation: (url) => Effect.fail(HttpError.make({ url, message: "unexpected redirect lookup" })),
  })
  const host = Host.of({
    platform: "linux",
    arch: "x64",
    home,
    cacheHome: home,
    uid: 1,
    pid: 1,
    env: {},
    now: Effect.succeed(0),
    isPidAlive: () => Effect.succeed(true),
  })
  const output = Output.of({
    write: () => Effect.void,
    writeError: () => Effect.void,
    err: () => Effect.void,
    warn: () => Effect.void,
  })
  const layer = Layer.mergeAll(
    BunServices.layer,
    LinksPosix,
    LockPosix,
    ProcLive,
    Layer.succeed(Host, host),
    Layer.succeed(Http, http),
    Layer.succeed(Output, output),
    runningLayer,
  )
  const failureResult = await Effect.runPromise(
    refreshStaticRelease(spec, home, 10_000).pipe(Effect.result, Effect.provide(layer)),
  )
  expect(failureResult._tag).toBe("Failure")
  const result = await Effect.runPromise(
    currentStaticRelease(spec, home).pipe(Effect.provide(BunServices.layer)),
  )
  expect(result).toEqual(Option.none())
})

test("reports malformed JSON separately from an invalid manifest", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "static-release-"))
  roots.push(home)
  let body = "{"
  const host = Host.of({
    platform: "linux",
    arch: "x64",
    home,
    cacheHome: home,
    uid: 1,
    pid: 1,
    env: {},
    now: Effect.succeed(0),
    isPidAlive: () => Effect.succeed(true),
  })
  const http = Http.of({
    getOk: () => Effect.succeed(new TextEncoder().encode(body)),
    redirectLocation: (url) => Effect.fail(HttpError.make({ url, message: "unexpected redirect lookup" })),
  })
  const output = Output.of({
    write: () => Effect.void,
    writeError: () => Effect.void,
    err: () => Effect.void,
    warn: () => Effect.void,
  })
  const layer = Layer.mergeAll(
    BunServices.layer,
    LinksPosix,
    LockPosix,
    ProcLive,
    Layer.succeed(Host, host),
    Layer.succeed(Http, http),
    Layer.succeed(Output, output),
    runningLayer,
  )
  const first = await Effect.runPromise(
    refreshStaticRelease(spec, home, 10_000).pipe(Effect.result, Effect.provide(layer)),
  )
  expect(first._tag).toBe("Failure")
  if (first._tag === "Failure") {
    expect(first.failure.message).toBe("release manifest parse failed")
  }
  body = "{}"
  const second = await Effect.runPromise(
    refreshStaticRelease(spec, home, 10_000).pipe(Effect.result, Effect.provide(layer)),
  )
  expect(second._tag).toBe("Failure")
  if (second._tag === "Failure") {
    expect(second.failure.message).toBe("invalid release manifest")
  }
})

const sourceLayer = (
  home: string,
  responses: Readonly<Record<string, Uint8Array | string>>,
  redirects: Readonly<Record<string, string>> = {},
) => {
  const requested: string[] = []
  const http = Http.of({
    getOk: (url) => {
      requested.push(url)
      const body = responses[url]
      return body === undefined
        ? Effect.fail(HttpError.make({ url, message: "not found" }))
        : Effect.succeed(typeof body === "string" ? new TextEncoder().encode(body) : body)
    },
    redirectLocation: (url) => {
      const location = redirects[url]
      return location === undefined
        ? Effect.fail(HttpError.make({ url, message: "no redirect" }))
        : Effect.succeed(location)
    },
  })
  const host = Host.of({
    platform: "linux",
    arch: "x64",
    home,
    cacheHome: home,
    uid: 1,
    pid: 1,
    env: {},
    now: Effect.succeed(0),
    isPidAlive: () => Effect.succeed(true),
  })
  const output = Output.of({
    write: () => Effect.void,
    writeError: () => Effect.void,
    err: () => Effect.void,
    warn: () => Effect.void,
  })
  const layer = Layer.mergeAll(
    BunServices.layer,
    LinksPosix,
    LockPosix,
    ProcLive,
    Layer.succeed(Host, host),
    Layer.succeed(Http, http),
    Layer.succeed(Output, output),
    runningLayer,
  )
  return { layer, requested }
}

const executable = (body: string) => new TextEncoder().encode(`#!/bin/sh\n${body}\n`)
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")

test("installs a raw executable from the latest GitHub release and verifies its checksum", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "static-release-"))
  roots.push(home)
  const binary = executable('[ "$1" = --version ] && echo 2.1.0')
  const release: StaticRelease = {
    source: { _tag: "GitHub", repo: "owner/tool", tagPrefix: "v", checksums: "SHA256SUMS.txt" },
    installSegments: ["install"],
    executableSegments: ["tool"],
    tarRoot: null,
    targets: { "linux-x64": "tool-linux-x64" },
    manSegments: null,
    manDestSegments: null,
  }
  const download = "https://github.com/owner/tool/releases/download/v2.1.0/"
  const { layer, requested } = sourceLayer(
    home,
    {
      [`${download}SHA256SUMS.txt`]: `${digest(binary)}  tool-linux-x64\n${Str.repeat(64)("0")}  tool-darwin-arm64\n`,
      [`${download}tool-linux-x64`]: binary,
    },
    { "https://github.com/owner/tool/releases/latest": "https://github.com/owner/tool/releases/tag/v2.1.0" },
  )
  const installed = await Effect.runPromise(
    prepareStaticRelease(release, home, 10_000).pipe(Effect.provide(layer)),
  )
  expect(installed).toBe(path.join(home, "install/_versions/2.1.0/tool"))
  expect(Bun.spawnSync([installed, "--version"]).stdout.toString()).toBe("2.1.0\n")
  expect(existsSync(path.join(home, "install/_versions/2.1.0/distribution"))).toBe(false)
  expect(requested).toEqual([`${download}SHA256SUMS.txt`, `${download}tool-linux-x64`])
})

test("rejects a GitHub asset whose checksum does not match or a tag without the expected prefix", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "static-release-"))
  roots.push(home)
  const release: StaticRelease = {
    source: { _tag: "GitHub", repo: "owner/tool", tagPrefix: "rust-v", checksums: "SUMS" },
    installSegments: ["install"],
    executableSegments: ["tool"],
    tarRoot: null,
    targets: { "linux-x64": "tool-linux-x64" },
    manSegments: null,
    manDestSegments: null,
  }
  const latest = "https://github.com/owner/tool/releases/latest"
  const download = "https://github.com/owner/tool/releases/download/rust-v1.0.0/"
  const tampered = sourceLayer(
    home,
    {
      [`${download}SUMS`]: `${Str.repeat(64)("0")}  tool-linux-x64\n`,
      [`${download}tool-linux-x64`]: executable(""),
    },
    { [latest]: "https://github.com/owner/tool/releases/tag/rust-v1.0.0" },
  )
  const mismatch = await Effect.runPromise(
    refreshStaticRelease(release, home, 10_000).pipe(Effect.result, Effect.provide(tampered.layer)),
  )
  expect(mismatch._tag === "Failure" && mismatch.failure.message).toBe("checksum mismatch for release-1.0.0")
  const wrongTag = sourceLayer(home, {}, { [latest]: "https://github.com/owner/tool/releases/tag/v1.0.0" })
  const prefix = await Effect.runPromise(
    refreshStaticRelease(release, home, 10_000).pipe(Effect.result, Effect.provide(wrongTag.layer)),
  )
  expect(prefix._tag === "Failure" && prefix.failure.message).toContain("unexpected latest release location")
  const current = await Effect.runPromise(
    currentStaticRelease(release, home).pipe(Effect.provide(BunServices.layer)),
  )
  expect(Option.isNone(current)).toBe(true)
})

test("installs a CDN release archive from version and checksum documents and smoke-checks it", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "static-release-"))
  roots.push(home)
  const source = path.join(home, "source")
  mkdirSync(path.join(source, "tool"), { recursive: true })
  writeFileSync(path.join(source, "tool/run"), '#!/bin/sh\n[ "$1" = --version ] && exit 3\n')
  chmodSync(path.join(source, "tool/run"), 0o755)
  const archivePath = path.join(home, "tool.tar.gz")
  expect(Bun.spawnSync(["tar", "-czf", archivePath, "-C", source, "."]).exitCode).toBe(0)
  const archive = new Uint8Array(readFileSync(archivePath))
  const release: StaticRelease = {
    source: {
      _tag: "Cdn",
      versionUrl: "https://cdn.test/version.txt",
      assetUrl: "https://cdn.test/{version}/tool-{target}.tar.gz",
      checksumUrl: "https://cdn.test/{version}/{target}.sha256",
    },
    installSegments: ["install"],
    executableSegments: ["run"],
    tarRoot: "tool",
    targets: { "linux-x64": "linux-x64" },
    manSegments: null,
    manDestSegments: null,
  }
  const { layer } = sourceLayer(home, {
    "https://cdn.test/version.txt": "0.0.17-gabc\n",
    "https://cdn.test/0.0.17-gabc/linux-x64.sha256": `${digest(archive)}  tool-linux-x64.tar.gz\n`,
    "https://cdn.test/0.0.17-gabc/tool-linux-x64.tar.gz": archive,
  })
  // The archive's executable fails its smoke check, so nothing is published.
  const failed = await Effect.runPromise(
    refreshStaticRelease(release, home, 10_000).pipe(Effect.result, Effect.provide(layer)),
  )
  expect(failed._tag === "Failure" && failed.failure.message).toContain("smoke check failed")
  expect(existsSync(path.join(home, "install/_versions/0.0.17-gabc"))).toBe(false)
  writeFileSync(path.join(source, "tool/run"), "#!/bin/sh\n")
  expect(Bun.spawnSync(["tar", "-czf", archivePath, "-C", source, "."]).exitCode).toBe(0)
  const fixed = new Uint8Array(readFileSync(archivePath))
  const repaired = sourceLayer(home, {
    "https://cdn.test/version.txt": "0.0.17-gabc\n",
    "https://cdn.test/0.0.17-gabc/linux-x64.sha256": `${digest(fixed)}\n`,
    "https://cdn.test/0.0.17-gabc/tool-linux-x64.tar.gz": fixed,
  })
  const refreshed = await Effect.runPromise(
    refreshStaticRelease(release, home, 10_000).pipe(Effect.provide(repaired.layer)),
  )
  expect(refreshed).toBe(true)
  expect(readlinkSync(path.join(home, "install/_versions/current"))).toBe("0.0.17-gabc")
  expect(existsSync(path.join(home, "install/_versions/0.0.17-gabc/run"))).toBe(true)
})

test("installs a ZIP release archive on POSIX hosts", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "static-release-"))
  roots.push(home)
  // A ZIP holding one executable file, `tool`, that contains "#!/bin/sh\n".
  const archive = new Uint8Array(
    Buffer.from(
      "UEsDBBQAAAAAAAAAIVAdnfsECgAAAAoAAAAEAAAAdG9vbCMhL2Jpbi9zaApQSwECFAMUAAAAAAAAACFQHZ37BAoAAAAKAAAABAAAAAAAAAAAAAAA7YEAAAAAdG9vbFBLBQYAAAAAAQABADIAAAAsAAAAAAA=",
      "base64",
    ),
  )
  const release: StaticRelease = {
    source: {
      _tag: "Cdn",
      versionUrl: "https://cdn.test/version.txt",
      assetUrl: "https://cdn.test/{version}/{target}.zip",
      checksumUrl: "https://cdn.test/{version}/{target}.sha256",
    },
    installSegments: ["install"],
    executableSegments: ["tool"],
    tarRoot: null,
    targets: { "linux-x64": "tool" },
    manSegments: null,
    manDestSegments: null,
  }
  const { layer } = sourceLayer(home, {
    "https://cdn.test/version.txt": "1.0.0\n",
    "https://cdn.test/1.0.0/tool.sha256": `${digest(archive)}\n`,
    "https://cdn.test/1.0.0/tool.zip": archive,
  })
  const installed = await Effect.runPromise(
    prepareStaticRelease(release, home, 10_000).pipe(Effect.provide(layer)),
  )
  expect(installed).toBe(path.join(home, "install/_versions/1.0.0/tool"))
  expect(readFileSync(installed, "utf8")).toBe("#!/bin/sh\n")
})
