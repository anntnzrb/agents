// POSIX shell-word splitting for configured agent command lines.
/** Split a command string with POSIX shell-word rules: quotes, backslash escapes, and blanks. */
export const shellSplit = (text: string): Array<string> => {
  const words: Array<string> = []
  let current = ""
  let inWord = false
  let quote: "'" | '"' | undefined
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] ?? ""
    if (quote === "'") {
      if (char === "'") quote = undefined
      else current += char
      continue
    }
    if (quote === '"') {
      if (char === '"') quote = undefined
      else if (char === "\\" && index + 1 < text.length && '\\"$`\n'.includes(text[index + 1] ?? "")) {
        index += 1
        if (text[index] !== "\n") current += text[index] ?? ""
      } else current += char
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      inWord = true
    } else if (char === "\\") {
      index += 1
      if (index < text.length && text[index] !== "\n") current += text[index] ?? ""
      inWord = true
    } else if (/\s/.test(char)) {
      if (inWord) words.push(current)
      current = ""
      inWord = false
    } else {
      current += char
      inWord = true
    }
  }
  if (quote !== undefined) throw new Error("No closing quotation")
  if (inWord) words.push(current)
  return words
}
