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

const extractTool = Effect.fn("StaticRelease.extractTool")(function* (
  archive: Uint8Array,
  stage: string,
  suffix: string,
  timeoutMs: number,
) {
  const fs = yield* FileSystem.FileSystem
  const proc = yield* Proc
  const file = yield* fs.makeTempFileScoped({ suffix })
  yield* fs.writeFile(file, archive)
  const result = yield* proc.run(["tar", "-xf", file, "-C", stage], { timeoutMs })
  if (!processSucceeded(result)) {
    return yield* failure(`archive extraction failed: ${result.stderr || "tar failed"}`)
  }
})

/**
 * Manifest assets are always archives (ZIP on Windows, gzip tar elsewhere). Other sources name their
 * assets, so the extension decides; an asset without an archive extension is the executable itself.
 */
const assetFormat = (release: StaticRelease, url: string): "zip" | "tar.gz" | "raw" => {
  if (release.source._tag === "Manifest") {
    return "tar.gz"
  }
  const name = Str.toLowerCase(Str.split(url, /[?#]/u)[0] ?? "")
  if (Str.endsWith(".zip")(name)) {
    return "zip"
  }
  return Str.endsWith(".tar.gz")(name) || Str.endsWith(".tgz")(name) ? "tar.gz" : "raw"
}

const download = Effect.fn("StaticRelease.download")(function* (
  asset: StaticReleaseAsset,
  version: string,
  timeoutMs: number,
) {
  const http = yield* Http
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
  return archive
})

/** Writes the asset into `stage` and returns the directory that holds the release. */
const unpack = Effect.fn("StaticRelease.unpack")(function* (
  release: StaticRelease,
  asset: { readonly url: string; readonly bytes: Uint8Array },
  stage: string,
  timeoutMs: number,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const format = assetFormat(release, asset.url)
  if (format === "raw") {
    const executable = releaseExecutable(path, stage, release)
    yield* fs.makeDirectory(path.dirname(executable), { recursive: true })
    yield* fs.writeFile(executable, asset.bytes, { mode: 0o755 })
    yield* fs.chmod(executable, 0o755)
  } else if (path.sep === "\\") {
    yield* extractZip(asset.bytes, stage, timeoutMs)
  } else if (format === "zip") {
    yield* extractTool(asset.bytes, stage, ".zip", timeoutMs)
  } else {
    yield* extract(asset.bytes, stage).pipe(
      Effect.timeoutOrElse({
        duration: Math.max(0, timeoutMs),
        orElse: () => Effect.fail(failure("archive extraction timed out")),
      }),
    )
  }
  return format === "tar.gz" && release.tarRoot !== null ? path.join(stage, release.tarRoot) : stage
})

const install = Effect.fn("StaticRelease.install")(function* (
  release: StaticRelease,
  target: { readonly versions: string; readonly version: string; readonly asset: StaticReleaseAsset },
  timeoutMs: number,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const proc = yield* Proc
  const { versions, version, asset } = target
  yield* Effect.scoped(
    Effect.gen(function* () {
      const stage = yield* fs.makeTempDirectoryScoped({ directory: versions, prefix: ".stage-" })
      const bytes = yield* download(asset, version, timeoutMs)
      const root = yield* unpack(release, { url: asset.url, bytes }, stage, timeoutMs)
      // Devin's updater reads its install channel from this marker.
      if (release.source._tag === "Manifest") {
        const channel = path.sep === "\\" ? "powershell\n" : "curl-bash\n"
        yield* fs.writeFileString(path.join(root, "distribution"), channel)
      }
      const executable = releaseExecutable(path, root, release)
      if (!(yield* isExecutable(executable))) {
        return yield* failure(`static release ${version} has no executable ${executable}`)
      }
      const smoke = yield* proc.run([executable, "--version"], { cwd: root, timeoutMs })
      if (!processSucceeded(smoke)) {
        return yield* failure(`static release ${version} smoke check failed: ${smoke.stderr || smoke.stdout}`)
      }
      const versionDir = path.join(versions, version)
      yield* fs.remove(versionDir, { recursive: true, force: true })
      yield* publishDirectory(root, versionDir)
    }),
  )
})

const fetchText = Effect.fn("StaticRelease.fetchText")(function* (
  url: string,
  timeoutMs: number,
  label: string,
) {
  const http = yield* Http
  const bytes = yield* http.getOk(url, timeoutMs, label)
  return new TextDecoder().decode(bytes)
})

const fill = (
  template: string,
  values: { readonly version: string; readonly target: string; readonly exe: string },
) =>
  pipe(
    template,
    Str.replaceAll("{version}", encodeURIComponent(values.version)),
    Str.replaceAll("{target}", encodeURIComponent(values.target)),
    Str.replaceAll("{exe}", values.exe),
  )

const releaseVersion = (version: string) =>
  isReleaseVersion(version) && version !== "." && version !== ".."
    ? Effect.succeed(version)
    : Effect.fail(failure(`invalid static release version: ${version}`))

/** Resolves the latest version and the asset for `target`, with its expected SHA-256. */
const resolveLatest = Effect.fn("StaticRelease.resolveLatest")(function* (
  release: StaticRelease,
  target: string,
  timeoutMs: number,
) {
  const http = yield* Http
  const host = yield* Host
  const source = release.source
  if (source._tag === "Manifest") {
    const manifest = yield* fetchManifest(source.url, timeoutMs)
    const version = yield* releaseVersion(manifest.version)
    const asset = manifest.platforms[target]
    if (asset === undefined) {
      return yield* failure(`static release ${version} missing platform ${target}`)
    }
    return { version, asset }
  }
  if (source._tag === "GitHub") {
    // A GitHub mirror can replace the base URL; the default is github.com.
    const base = Str.replace(/\/+$/u, "")(host.env["AGENTS_SYNC_GITHUB_URL"] ?? "https://github.com")
    const latest = `${base}/${source.repo}/releases/latest`
    const location = yield* http.redirectLocation(latest, timeoutMs, "latest release lookup failed")
    const tag = decodeURIComponent(Str.split(new URL(location).pathname, "/").at(-1) ?? "")
    if (
      !Str.startsWith(source.tagPrefix)(tag) ||
      !/\/releases\/tag\/[^/]+$/u.test(new URL(location).pathname)
    ) {
      return yield* failure(`unexpected latest release location: ${location}`)
    }
    const version = yield* releaseVersion(Str.slice(source.tagPrefix.length)(tag))
    const assets = `${base}/${source.repo}/releases/download/${encodeURIComponent(tag)}/`
    const sums = yield* fetchText(`${assets}${source.checksums}`, timeoutMs, "checksum fetch failed")
    const sha256 = checksumFor(sums, target)
    if (sha256 === undefined) {
      return yield* failure(`static release ${version} has no checksum for ${target}`)
    }
    return { version, asset: { url: `${assets}${encodeURIComponent(target)}`, sha256 } }
  }
  const latest = yield* fetchText(source.versionUrl, timeoutMs, "release version fetch failed")
  const version = yield* releaseVersion(Str.trim(latest))
  const values = { version, target, exe: host.platform === "win32" ? ".exe" : "" }
  const sums = yield* fetchText(fill(source.checksumUrl, values), timeoutMs, "checksum fetch failed")
  const sha256 = checksumFor(sums)
  if (sha256 === undefined) {
    return yield* failure(`static release ${version} has no checksum for ${target}`)
  }
  return { version, asset: { url: fill(source.assetUrl, values), sha256 } }
})

/** A short name for the release in diagnostics. */
const releaseLabel = (release: StaticRelease) => {
  const source = release.source
  return source._tag === "Manifest" ? source.url : source._tag === "GitHub" ? source.repo : source.versionUrl
}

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
  const { version, asset } = yield* resolveLatest(release, target, timeoutMs)
  const versionDir = path.join(versions, version)
  const executable = releaseExecutable(path, versionDir, release)
  if (!(yield* isExecutable(executable))) {
    yield* install(release, { versions, version, asset }, timeoutMs)
  }
  if (!(yield* isExecutable(executable))) {
    return yield* failure(`static release ${version} has no executable ${executable}`)
  }
  yield* publish(release, home, version, running)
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
        yield* output.warn(`refresh-packages: ${releaseLabel(release)}: cache lock busy; skipping`)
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
