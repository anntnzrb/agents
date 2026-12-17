// Match JSON values against the JSON Schema subset the `schema` command emits.
type Json = null | boolean | number | string | Json[] | JsonObject
type JsonObject = { [key: string]: Json }

const isJsonObject = (value: Json | undefined): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const enumMatches = (schema: JsonObject, value: Json): boolean => {
  const allowed = schema["enum"]
  return Array.isArray(allowed) && allowed.some((item) => Bun.deepEquals(item, value))
}

const anyOfMatches = (schema: JsonObject, value: Json): boolean => {
  const variants = schema["anyOf"]
  if (!Array.isArray(variants)) return false
  return variants.some((variant) => isJsonObject(variant) && schemaTypeMatches(variant, value))
}

const arrayMatches = (schema: JsonObject, value: Json): boolean => {
  if (!Array.isArray(value)) return false
  const itemSchema = schema["items"]
  if (!isJsonObject(itemSchema)) return true
  return value.every((item) => schemaTypeMatches(itemSchema, item))
}

const additionalObjectMatches = (schema: JsonObject, value: JsonObject): boolean => {
  const additional = schema["additionalProperties"]
  if (isJsonObject(additional))
    return Object.values(value).every((item) => schemaTypeMatches(additional, item))
  return true
}

const requiredKeys = (schema: JsonObject): string[] => {
  const required = schema["required"]
  if (!Array.isArray(required)) return []
  return required.filter((item): item is string => typeof item === "string")
}

const propertiesMatch = (schema: JsonObject, value: JsonObject, properties: JsonObject): boolean => {
  if (!requiredKeys(schema).every((key) => Object.hasOwn(value, key))) return false
  if (
    schema["additionalProperties"] === false &&
    !Object.keys(value).every((key) => Object.hasOwn(properties, key))
  ) {
    return false
  }
  for (const [key, itemSchema] of Object.entries(properties)) {
    const item = value[key]
    if (!Object.hasOwn(value, key) || item === undefined || !isJsonObject(itemSchema)) continue
    if (!schemaTypeMatches(itemSchema, item)) return false
  }
  return true
}

const objectMatches = (schema: JsonObject, value: Json): boolean => {
  if (!isJsonObject(value)) return false
  const properties = schema["properties"]
  if (!isJsonObject(properties)) return additionalObjectMatches(schema, value)
  return propertiesMatch(schema, value, properties)
}

const scalarMatches = (kind: Json | undefined, value: Json): boolean => {
  switch (kind) {
    case "string":
      return typeof value === "string"
    case "boolean":
      return typeof value === "boolean"
    case "integer":
      return typeof value === "number" && Number.isInteger(value)
    case "number":
      return typeof value === "number"
    case "null":
      return value === null
    default:
      return true
  }
}

/** Return whether a value matches the supported schema subset. */
export const schemaTypeMatches = (schema: JsonObject, value: Json): boolean => {
  if (Object.hasOwn(schema, "const") && !Bun.deepEquals(schema["const"], value)) return false
  if (Object.hasOwn(schema, "enum")) return enumMatches(schema, value)
  if (Object.hasOwn(schema, "anyOf")) return anyOfMatches(schema, value)
  const kind = schema["type"]
  if (kind === "array") return arrayMatches(schema, value)
  if (kind === "object") return objectMatches(schema, value)
  return scalarMatches(kind, value)
}

/** Return one failure line per record that is untyped, unknown to the schema, or invalid. */
export const schemaFailures = (records: JsonObject, rows: ReadonlyArray<JsonObject>): string[] => {
  const failures: string[] = []
  for (const row of rows) {
    const rowType = row["type"]
    if (typeof rowType !== "string") {
      failures.push(`missing type: ${JSON.stringify(row)}`)
      continue
    }
    const schema = Object.hasOwn(records, rowType) ? records[rowType] : undefined
    if (!isJsonObject(schema)) {
      failures.push(`no schema for ${rowType}`)
      continue
    }
    if (!schemaTypeMatches(schema, row)) failures.push(`invalid ${rowType}: ${JSON.stringify(row)}`)
  }
  return failures
}
