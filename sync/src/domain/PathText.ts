import { Array as Arr, String as Str } from "effect"

/** Keep native absolute paths distinct from slash-delimited relative state keys. */
export const joinPath = (...segments: readonly string[]): string => {
  const first = segments[0] ?? ""
  const volume = /^(?:[a-z]:(?=[\\/])|\\\\[^\\/]+[\\/][^\\/]+)/iu.exec(first)?.[0]
  const separator = volume === undefined ? "/" : "\\"
  const absolute = volume !== undefined || Str.startsWith("/")(first)
  const parts: string[] = []
  for (const [index, segment] of segments.entries()) {
    const tail = index === 0 && volume !== undefined ? Str.slice(volume.length)(segment) : segment
    for (const part of Str.split(tail, volume === undefined ? "/" : /[\\/]/u)) {
      if (part === "" || part === ".") {
        continue
      }
      if (part === ".." && parts.length > 0 && parts.at(-1) !== "..") {
        parts.pop()
      } else if (part !== ".." || !absolute) {
        parts.push(part)
      }
    }
  }
  const joined = Arr.join(separator)(parts)
  return absolute ? `${volume ?? ""}${separator}${joined}` : joined === "" ? "." : joined
}
