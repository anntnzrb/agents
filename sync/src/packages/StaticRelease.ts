import { Array as Arr, Effect, FileSystem, Option, Order, Path, pipe, Schema, String as Str } from "effect"

import type { StaticRelease } from "#domain/HarnessAdapters"
import { checksumFor, STATIC_RELEASE_VERSION_PATTERN, StaticReleaseManifest } from "#domain/ReleaseManifest"
import type { StaticReleaseAsset } from "#domain/ReleaseManifest"
import { parseTar, validateEntries } from "#domain/TarArchive"
import { Host } from "#platform/Host"
import { Links } from "#platform/Links"
import { Lock } from "#platform/Lock"
import { Proc, processSucceeded } from "#platform/Proc"
import { publishDirectory } from "#platform/PublishDirectory"
import { RunningExecutables } from "#platform/RunningExecutables"
import { Http } from "#services/Http"
import { Output } from "#services/Output"

export class StaticReleaseError extends Schema.TaggedError<
  StaticReleaseError,
  { readonly brand: unique symbol }
>()("StaticReleaseError", { message: Schema.String, cause: Schema.optional(Schema.Defect()) }) {}

const failure = (message: string, cause?: unknown) => StaticReleaseError.make({ message, cause })
const versionsPath = (path: Path.Path, home: string, release: StaticRelease) =>
  path.join(home, ...release.installSegments, "_versions")
const isReleaseVersion = (value: string) => STATIC_RELEASE_VERSION_PATTERN.test(value)

const releaseExecutable = (path: Path.Path, version: string, release: StaticRelease) => {
  const file = path.join(version, ...release.executableSegments)
  return path.sep === "\\" ? `${file}.exe` : file
}

const isExecutable = Effect.fn("StaticRelease.isExecutable")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  return yield* fs.stat(file).pipe(
    Effect.map((stat) => stat.type === "File" && (path.sep === "\\" || (stat.mode & 0o111) !== 0)),
    Effect.orElseSucceed(() => false),
  )
})

export const currentStaticRelease = Effect.fn("StaticRelease.current")(function* (
  release: StaticRelease,
  home: string,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const versions = versionsPath(path, home, release)
  return yield* Effect.gen(function* () {
    const link = path.join(versions, "current")
    if ((yield* fs.lstat(link)).type !== "SymbolicLink") {
      return Option.none<string>()
    }
    const root = yield* fs.realPath(versions)
    const version = yield* fs.realPath(link)
    if (path.dirname(version) !== root || !isReleaseVersion(path.basename(version))) {
      return Option.none<string>()
    }
    const executable = yield* fs.realPath(releaseExecutable(path, version, release))
    const relative = path.relative(version, executable)
    if (
      relative === "" ||
      relative === ".." ||
      Str.startsWith(`..${path.sep}`)(relative) ||
      path.isAbsolute(relative)
    ) {
      return Option.none<string>()
    }
    return (yield* isExecutable(executable)) ? Option.some(executable) : Option.none<string>()
  }).pipe(Effect.orElseSucceed(() => Option.none<string>()))
})

const extract = Effect.fn("StaticRelease.extract")(function* (archive: Uint8Array, stage: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const bytes = yield* Effect.tryPromise({
    try: () => {
      const blob = new Blob([new Uint8Array(archive)])
      const stream = blob.stream().pipeThrough(new DecompressionStream("gzip"))
      return new Response(stream).arrayBuffer().then((buffer) => new Uint8Array(buffer))
    },
    catch: (cause) => failure("archive extraction failed", cause),
  })
  const entries = yield* Effect.try({
    try: () => parseTar(bytes),
    catch: (cause) => failure("archive extraction failed", cause),
  })
  const linkEntries = yield* Effect.try({
    try: () => validateEntries(entries, stage, path),
    catch: (cause) => failure("archive extraction failed", cause),
  })
  for (const entry of entries) {
    if (entry.type !== "0" && entry.type !== "5") {
      continue
    }
    const dest = path.join(stage, entry.name)
    if (entry.type === "5") {
      yield* fs.makeDirectory(dest, { recursive: true })
    } else {
      yield* fs.makeDirectory(path.dirname(dest), { recursive: true })
      yield* fs.writeFile(dest, entry.data, { mode: entry.mode & 0o777 })
      yield* fs.chmod(dest, entry.mode & 0o777)
    }
  }
  for (const entry of linkEntries) {
    const dest = path.join(stage, entry.name)
    yield* fs.makeDirectory(path.dirname(dest), { recursive: true })
    yield* entry.type === "2" ? fs.symlink(entry.link, dest) : fs.link(path.join(stage, entry.link), dest)
  }
})

const publishMan = Effect.fn("StaticRelease.publishMan")(function* (
  release: StaticRelease,
  home: string,
  version: string,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const links = yield* Links
  const output = yield* Output
  const versions = versionsPath(path, home, release)
  const versionDir = path.join(versions, version)
  const current = path.join(versions, "current")
  if (path.sep === "\\" || release.manSegments === null || release.manDestSegments === null) {
    return
  }
  const source = path.join(versionDir, ...release.manSegments)
  if (!(yield* fs.exists(source))) {
    return
  }
  const dest = path.join(home, ...release.manDestSegments)
  yield* fs.makeDirectory(dest, { recursive: true })
  const names: string[] = []
  for (const name of yield* fs.readDirectory(source)) {
    const stat = yield* fs.stat(path.join(source, name)).pipe(Effect.option)
    if (Option.isSome(stat) && stat.value.type === "File") {
      names.push(name)
    }
  }
  for (const entry of yield* fs.readDirectoryEntries(dest)) {
    if (entry.type !== "SymbolicLink" || names.includes(entry.name)) {
      continue
    }
    const target = yield* fs.readLink(path.join(dest, entry.name))
    if (Str.startsWith(`${versions}${path.sep}`)(target)) {
      yield* fs.remove(path.join(dest, entry.name), { force: true })
    }
  }
  for (const name of Arr.sort(names, Order.String)) {
    const link = path.join(dest, name)
    const target = path.join(current, ...release.manSegments, name)
    yield* links
      .replaceLink(link, target)
      .pipe(Effect.catch((error) => output.warn(`man page conflict at ${link}: ${String(error)}`)))
  }
})

const publish = Effect.fn("StaticRelease.publish")(function* (
  release: StaticRelease,
  home: string,
  version: string,
  running: Option.Option<ReadonlySet<string>> | undefined,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const links = yield* Links
  const versions = versionsPath(path, home, release)
  const current = path.join(versions, "current")
  const old = yield* links.readLinkTarget(current)
  if (Option.isNone(old) || old.value !== version) {
    if (Option.isSome(old)) {
      yield* links.replaceLink(path.join(versions, "previous"), old.value)
    }
    yield* links.replaceLink(current, version)
  }
  // Prune only with a complete process listing: an unknown listing keeps every version,
  // and a version some process is executing from survives until it exits.
  const processes = running ?? (yield* (yield* RunningExecutables).get)
  if (Option.isSome(processes)) {
    const previous = yield* links.readLinkTarget(path.join(versions, "previous"))
    const keep = new Set([version, ...(Option.isSome(previous) ? [path.basename(previous.value)] : [])])
    for (const entry of yield* fs.readDirectoryEntries(versions)) {
      if (entry.type !== "Directory" || !isReleaseVersion(entry.name) || keep.has(entry.name)) {
        continue
      }
      const candidate = path.join(versions, entry.name)
      const real = yield* fs.realPath(candidate).pipe(Effect.orElseSucceed(() => candidate))
      if (!Arr.some([...processes.value], (p) => p === real || Str.startsWith(`${real}/`)(p))) {
        yield* fs.remove(candidate, { recursive: true, force: true })
      }
    }
  }
  yield* publishMan(release, home, version)
})

// Windows ships bsdtar, which reads ZIP archives and rejects traversal by default.
const extractZip = Effect.fn("StaticRelease.extractZip")(function* (
  archive: Uint8Array,
  stage: string,
  timeoutMs: number,
) {
  const fs = yield* FileSystem.FileSystem
  const proc = yield* Proc
  const file = yield* fs.makeTempFileScoped({ suffix: ".zip" })
  yield* fs.writeFile(file, archive)
  const result = yield* proc.run(["tar.exe", "-xf", file, "-C", stage], { timeoutMs })
  if (!processSucceeded(result)) {
    return yield* failure(`archive extraction failed: ${result.stderr || "tar.exe failed"}`)
  }
})

const install = Effect.fn("StaticRelease.install")(function* (
  versions: string,
  version: string,
  asset: { readonly url: string; readonly sha256: string },
  timeoutMs: number,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const http = yield* Http
  yield* Effect.scoped(
    Effect.gen(function* () {
      const stage = yield* fs.makeTempDirectoryScoped({ directory: versions, prefix: ".stage-" })
      const archive = yield* http.getOk(asset.url, timeoutMs, "download failed")
      const digest = yield* Effect.tryPromise({
        try: () => crypto.subtle.digest("SHA-256", new Uint8Array(archive)),
        catch: (cause) => failure("checksum failed", cause),
      })
      const actual = Arr.join(
        Array.from(new Uint8Array(digest), (byte) => Str.padStart(2, "0")(byte.toString(16))),
        "",
      )
      if (actual !== asset.sha256) {
        return yield* failure(`checksum mismatch for release-${version}`)
      }
      const windows = path.sep === "\\"
      yield* windows
        ? extractZip(archive, stage, timeoutMs)
        : extract(archive, stage).pipe(
            Effect.timeoutOrElse({
              duration: Math.max(0, timeoutMs),
              orElse: () => Effect.fail(failure("archive extraction timed out")),
            }),
          )
      yield* fs.writeFileString(path.join(stage, "distribution"), windows ? "powershell\n" : "curl-bash\n")
      const versionDir = path.join(versions, version)
      yield* fs.remove(versionDir, { recursive: true, force: true })
      yield* publishDirectory(stage, versionDir)
    }),
  )
})

const fetchManifest = Effect.fn("StaticRelease.fetchManifest")(function* (url: string, timeoutMs: number) {
  const http = yield* Http
  const bytes = yield* http.getOk(url, timeoutMs, "release manifest fetch failed")
  const parsed = yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(
    new TextDecoder().decode(bytes),
  ).pipe(Effect.mapError((cause) => failure("release manifest parse failed", cause)))
  return yield* Schema.decodeUnknownEffect(StaticReleaseManifest)(parsed).pipe(
    Effect.mapError((cause) => failure("invalid release manifest", cause)),
  )
})

const locked = Effect.fn("StaticRelease.locked")(function* (
  release: StaticRelease,
  home: string,
  timeoutMs: number,
  running?: Option.Option<ReadonlySet<string>>,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const host = yield* Host
  const versions = versionsPath(path, home, release)
  yield* fs.makeDirectory(versions, { recursive: true })
  const manifest = yield* fetchManifest(release.manifestUrl, timeoutMs)
  if (manifest.version === "." || manifest.version === "..") {
    return yield* failure("invalid release manifest version")
  }
  const normalizedArch = Str.toLowerCase(Str.trim(host.arch))
  const arch = ["aarch64", "arm64"].includes(normalizedArch)
    ? "arm64"
    : ["x86_64", "amd64", "x64"].includes(normalizedArch)
      ? "x64"
      : null
  if (arch === null) {
    return yield* failure(`unsupported architecture: ${host.arch}`)
  }
  const platform = `${host.platform}-${arch}`
  const target = release.targets[platform]
  if (target === undefined) {
    return yield* failure(`static release has no target for ${platform}`)
  }
  const asset = manifest.platforms[target]
  if (asset === undefined) {
    return yield* failure(`static release ${manifest.version} missing platform ${target}`)
  }
  const versionDir = path.join(versions, manifest.version)
  const executable = releaseExecutable(path, versionDir, release)
  if (!(yield* isExecutable(executable))) {
    yield* install(versions, manifest.version, asset, timeoutMs)
  }
  if (!(yield* isExecutable(executable))) {
    return yield* failure(`static release ${manifest.version} has no executable ${executable}`)
  }
  yield* publish(release, home, manifest.version, running)
  return executable
})

export const refreshStaticRelease = Effect.fn("StaticRelease.refresh")(function* (
  release: StaticRelease,
  home: string,
  timeoutMs: number,
  running?: Option.Option<ReadonlySet<string>>,
) {
  const path = yield* Path.Path
  const lock = yield* Lock
  const output = yield* Output
  const root = path.join(home, ...release.installSegments)
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const acquired = yield* lock.tryAcquireSyncLock(root, path.join(root, "lock"))
      if (Option.isNone(acquired)) {
        yield* output.warn(`refresh-packages: ${release.manifestUrl}: cache lock busy; skipping`)
        return false
      }
      yield* locked(release, home, timeoutMs, running)
      return true
    }),
  )
})

export const prepareStaticRelease = Effect.fn("StaticRelease.prepare")(function* (
  release: StaticRelease,
  home: string,
  timeoutMs: number,
) {
  const path = yield* Path.Path
  const lock = yield* Lock
  const output = yield* Output
  const root = path.join(home, ...release.installSegments)
  const acquire = Effect.gen(function* () {
    while (true) {
      const acquired = yield* lock.tryAcquireSyncLock(root, path.join(root, "lock"))
      if (Option.isSome(acquired)) {
        return
      }
      yield* Effect.sleep(25)
    }
  }).pipe(
    Effect.timeoutOrElse({
      duration: Math.max(0, timeoutMs),
      orElse: () => Effect.fail(failure(`timed out waiting for cache lock: ${path.join(root, "lock")}`)),
    }),
  )
  const prepare = Effect.scoped(
    Effect.gen(function* () {
      yield* acquire
      return yield* locked(release, home, timeoutMs)
    }),
  )
  return yield* prepare.pipe(
    Effect.catch((error) =>
      Effect.gen(function* () {
        const cached = yield* currentStaticRelease(release, home)
        if (Option.isNone(cached)) {
          return yield* error
        }
        const fs = yield* FileSystem.FileSystem
        const versions = yield* fs.realPath(versionsPath(path, home, release))
        const version = Str.split(path.relative(versions, cached.value), path.sep)[0]
        const detail = error instanceof Error ? error.message : String(error)
        yield* output.warn(`static release lookup failed (${detail}); using cached ${version}`)
        return cached.value
      }),
    ),
  )
})
