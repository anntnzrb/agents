// Verify emitted JSON-lines records against the schema contract.
//
// Bun does not order test files, so every test's records are also validated in the harness
// afterEach hook; this test checks everything collected in the process up to this point.
import { describe, expect, test } from "bun:test"

import { EXIT_SUCCESS, STDOUT_RECORDS, objectField, useHarness } from "./support/harness.ts"
import { schemaFailures, schemaTypeMatches } from "./support/schema.ts"

test("schema const rejects mismatched record tags and nullable alternatives", () => {
  const schema = { anyOf: [{ const: "worker" }, { const: null }] }
  expect(schemaTypeMatches(schema, "worker")).toBe(true)
  expect(schemaTypeMatches(schema, null)).toBe(true)
  expect(schemaTypeMatches(schema, "status")).toBe(false)
})

describe("schema contract", () => {
  const harness = useHarness()

  test("stdout records match schema", () => {
    const h = harness()
    const workerId = h.start("schema seed")
    const waited = h.invoke("wait", workerId, "--timeout", "5")
    expect(waited.exitCode, waited.stderr).toBe(EXIT_SUCCESS)
    const schemaResult = h.invoke("schema")
    expect(schemaResult.exitCode, schemaResult.stderr).toBe(EXIT_SUCCESS)
    const schemaRows = schemaResult.jsonLines()
    expect(schemaRows.length).toBeGreaterThan(0)
    const records = objectField(schemaRows[0] ?? {}, "records")
    expect(schemaFailures(records, STDOUT_RECORDS)).toEqual([])
  })
})
