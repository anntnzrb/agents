import { Console, Effect, Predicate, Schema } from "effect"

import { ErrorRecord } from "./domain/records.ts"

/** An expected command failure: emitted once at the CLI boundary as the error record plus exit code. */
export class CommandFailure extends Schema.TaggedError<CommandFailure, { readonly brand: unique symbol }>()(
  "CommandFailure",
  {
    code: Schema.String,
    message: Schema.String,
    exitCode: Schema.Int,
    id: Schema.optionalKey(Schema.String),
  },
) {}

export const fail = (code: string, message: string, exitCode: number, id?: string | undefined) =>
  new CommandFailure(id === undefined ? { code, message, exitCode } : { code, message, exitCode, id })

export const roundedOutput = (value: unknown): unknown => {
  if (typeof value === "number") return Number.isInteger(value) ? value : Math.round(value * 10) / 10
  if (Array.isArray(value)) return value.map(roundedOutput)
  if (Predicate.isObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, roundedOutput(item)]))
  }
  return value
}

export const writeStdoutLine = (text: string) => Console.log(text)

export const writeError = (message: string) => Console.error(`clankctl: ${message}`)

/** Encode a record through its schema, round floats, and print it as one compact JSON line. */
export const encodeRecord = <S extends Schema.ConstraintEncoder<unknown>>(
  schema: S,
  value: S["Type"],
): unknown => roundedOutput(Schema.encodeSync(schema)(value))

export const emitObject = (value: unknown) => writeStdoutLine(JSON.stringify(roundedOutput(value)))

export const emit = <S extends Schema.ConstraintEncoder<unknown>>(schema: S, value: S["Type"]) =>
  emitObject(encodeRecord(schema, value))

export const emitError = Effect.fnUntraced(function* (
  code: string,
  message: string,
  id?: string | undefined,
) {
  yield* emit(
    ErrorRecord,
    id === undefined ? { type: "error", code, message } : { type: "error", code, message, id },
  )
  yield* writeError(message)
})

export const filterFields = (record: unknown, fields: string | undefined): unknown => {
  if (fields === undefined || !Predicate.isObject(record)) return record
  const wanted = new Set(
    fields
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part !== ""),
  )
  return Object.fromEntries(
    Object.entries(record).filter(([key]) => key === "type" || key === "id" || wanted.has(key)),
  )
}
