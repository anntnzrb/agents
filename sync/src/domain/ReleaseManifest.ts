import { Schema, String as Str } from "effect"

const SHA256 = /^[a-f0-9]{64}$/u

export const StaticReleaseAsset = Schema.Struct({
  url: Schema.String,
  sha256: Schema.String.check(Schema.isPattern(SHA256)),
})
export type StaticReleaseAsset = typeof StaticReleaseAsset.Type

/**
 * Finds `asset` in a checksum file of `<sha256>  <name>` lines (`*<name>` marks binary mode).
 * Without `asset`, the file holds one digest, optionally followed by a name.
 */
export const checksumFor = (text: string, asset?: string): string | undefined => {
  for (const line of Str.split(text, /\r?\n/u)) {
    const [digest, name] = Str.split(Str.trim(line), /\s+\*?/u)
    const sha = digest === undefined ? undefined : Str.toLowerCase(digest)
    if (sha !== undefined && SHA256.test(sha) && (asset === undefined || name === asset)) {
      return sha
    }
  }
  return undefined
}

export const STATIC_RELEASE_VERSION_PATTERN = /^[A-Za-z0-9._-]+$/u

export const StaticReleaseManifest = Schema.Struct({
  version: Schema.String.check(Schema.isPattern(STATIC_RELEASE_VERSION_PATTERN)),
  platforms: Schema.Record(Schema.String, StaticReleaseAsset),
})
export type StaticReleaseManifest = typeof StaticReleaseManifest.Type
