import { Array as Arr, Option, String as Str } from "effect"
import type { Path } from "effect"

export interface TarEntry {
  readonly name: string
  readonly type: string
  readonly link: string
  readonly mode: number
  readonly data: Uint8Array
}
const text = (bytes: Uint8Array) => Str.replace(/\0.*$/su, "")(new TextDecoder().decode(bytes))
const octal = (bytes: Uint8Array) => Number.parseInt(Str.trim(text(bytes)) || "0", 8)
const safeName = (name: string) =>
  name !== "" && !Str.startsWith("/")(name) && !Str.split(name, "/").includes("..")

const parsePax = (data: Uint8Array, pax: Record<string, string>): void => {
  let index = 0
  while (index < data.length) {
    const space = data.indexOf(32, index)
    if (space === -1) {
      throw new Error("invalid pax header")
    }
    const length = Number(text(data.subarray(index, space)))
    if (!Number.isSafeInteger(length) || length <= space - index + 1 || index + length > data.length) {
      throw new Error("invalid pax header")
    }
    const record = new TextDecoder().decode(data.subarray(space + 1, index + length - 1))
    const equals = Str.indexOf("=")(record)
    if (Option.isSome(equals) && equals.value > 0) {
      pax[Str.slice(0, equals.value)(record)] = Str.slice(equals.value + 1)(record)
    }
    index += length
  }
}

const tarSize = (header: Uint8Array, offset: number, length: number): number => {
  const size = octal(header.subarray(124, 136))
  if (!Number.isSafeInteger(size) || size < 0 || offset + 512 + size > length) {
    throw new Error("invalid tar entry size")
  }
  const expected = octal(header.subarray(148, 156))
  const checksum = header.reduce((sum, byte, index) => sum + (index >= 148 && index < 156 ? 32 : byte), 0)
  if (checksum !== expected) {
    throw new Error("invalid tar checksum")
  }
  return size
}

// Parse and validate the whole archive before writing anything. Never follow an archive symlink.
export const parseTar = (bytes: Uint8Array): TarEntry[] => {
  const entries: TarEntry[] = []
  let offset = 0
  let longName = ""
  let longLink = ""
  let pax: Record<string, string> = {}
  while (offset + 512 <= bytes.length) {
    const header = bytes.subarray(offset, offset + 512)
    if (header.every((byte) => byte === 0)) {
      break
    }
    const size = tarSize(header, offset, bytes.length)
    const type = text(header.subarray(156, 157)) || "0"
    const data = bytes.subarray(offset + 512, offset + 512 + size)
    offset += 512 + Math.ceil(size / 512) * 512
    if (type === "L") {
      longName = text(data)
      continue
    }
    if (type === "K") {
      longLink = text(data)
      continue
    }
    if (type === "x" || type === "g") {
      parsePax(data, pax)
      continue
    }
    const prefix = text(header.subarray(345, 500))
    const baseName = text(header.subarray(0, 100))
    const name = pax["path"] ?? (longName || (prefix === "" ? baseName : `${prefix}/${baseName}`))
    const link = pax["linkpath"] ?? (longLink || text(header.subarray(157, 257)))
    longName = ""
    longLink = ""
    pax = {}
    if (!safeName(name) || !["0", "5", "1", "2"].includes(type)) {
      throw new Error(`unsafe tar entry: ${name}`)
    }
    entries.push({
      name: Str.replace(/\/$/u, "")(name),
      type,
      link,
      mode: octal(header.subarray(100, 108)),
      data,
    })
  }
  return entries
}

export const validateEntries = (entries: readonly TarEntry[], stage: string, path: Path.Path): TarEntry[] => {
  const linkEntries: TarEntry[] = []
  for (const entry of entries) {
    if (entry.type === "1" || entry.type === "2") {
      linkEntries.push(entry)
    }
  }
  const links = new Set(Arr.map((entry: TarEntry) => path.normalize(entry.name))(linkEntries))
  for (const entry of entries) {
    const dest = path.join(stage, entry.name)
    const parts = Str.split(path.normalize(entry.name), path.sep)
    for (let i = 1; i < parts.length; i++) {
      if (links.has(Arr.join(parts.slice(0, i), path.sep))) {
        throw new Error(`unsafe tar entry: ${entry.name}`)
      }
    }
    if (entry.type === "1" || entry.type === "2") {
      const base = entry.type === "1" ? stage : path.dirname(dest)
      const relative = path.relative(stage, path.resolve(base, entry.link))
      if (path.isAbsolute(entry.link) || relative === ".." || Str.startsWith(`..${path.sep}`)(relative)) {
        throw new Error(`unsafe tar link: ${entry.name}`)
      }
      const targetParts = Str.split(relative, path.sep)
      for (let i = 1; i <= targetParts.length; i++) {
        if (links.has(Arr.join(targetParts.slice(0, i), path.sep))) {
          throw new Error(`unsafe tar link: ${entry.name}`)
        }
      }
    }
  }
  return linkEntries
}
