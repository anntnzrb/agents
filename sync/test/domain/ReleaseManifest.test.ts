import { expect, test } from "bun:test"

import { Effect, Schema, String as Str } from "effect"

import { checksumFor, StaticReleaseManifest } from "#domain/ReleaseManifest"

const parse = Schema.decodeUnknownEffect(StaticReleaseManifest)
const decode = (input: unknown) => Effect.runSync(parse(input))
const valid = {
  version: "1.2.3-rc_1",
  platforms: {
    "darwin-arm64": { url: "https://example.test/a", sha256: Str.repeat(64)("a"), ignored: true },
  },
  ignored: true,
}

test("decodes manifest and ignores unknown fields", () => {
  expect(decode(valid)).toEqual({
    version: valid.version,
    platforms: { "darwin-arm64": { url: "https://example.test/a", sha256: Str.repeat(64)("a") } },
  })
})

test("rejects invalid versions, checksums and payloads", () => {
  for (const version of ["", "../1", "1/2", "1 2"]) {
    expect(() => decode({ ...valid, version })).toThrow()
  }
  for (const sha256 of [Str.repeat(63)("a"), Str.repeat(64)("A"), Str.repeat(64)("g")]) {
    expect(() => decode({ ...valid, platforms: { x: { url: "x", sha256 } } })).toThrow()
  }
  expect(() => decode({ version: "1", platforms: [] })).toThrow()
})

test("finds an asset's checksum in a checksum file", () => {
  const a = Str.repeat(64)("a")
  const b = Str.repeat(64)("b")
  const sums = `${a}  tool-linux.tar.gz\r\n${Str.toUpperCase(b)} *tool-windows.zip\n`
  expect(checksumFor(sums, "tool-linux.tar.gz")).toBe(a)
  expect(checksumFor(sums, "tool-windows.zip")).toBe(b)
  expect(checksumFor(sums, "tool.tar.gz")).toBeUndefined()
  expect(checksumFor(`${b}\n`)).toBe(b)
  expect(checksumFor(`${b}  amp-linux-x64\n`)).toBe(b)
  expect(checksumFor("not-a-digest  tool")).toBeUndefined()
})
