# Copyright (c) 2026
"""Verify emitted JSON-lines records against the schema contract."""

from typing import cast

from tests.conftest import (
    EXIT_SUCCESS,
    STDOUT_RECORDS,
    Harness,
    JsonObject,
    is_json_object,
    is_plain_int,
    object_field,
)


def _enum_matches(schema: JsonObject, value: object) -> bool:
    """Return whether a value belongs to an enum schema."""
    allowed = schema.get("enum")
    return isinstance(allowed, list) and value in allowed


def _any_of_matches(schema: JsonObject, value: object) -> bool:
    """Return whether a value matches any schema variant."""
    variants = schema.get("anyOf")
    if not isinstance(variants, list):
        return False
    return any(
        is_json_object(variant) and schema_type_matches(variant, value)
        for variant in cast("list[object]", variants)
    )


def _array_matches(schema: JsonObject, value: object) -> bool:
    """Return whether a value matches an array schema."""
    if not isinstance(value, list):
        return False
    item_schema = schema.get("items")
    if not is_json_object(item_schema):
        return True
    return all(
        schema_type_matches(item_schema, item) for item in cast("list[object]", value)
    )


def _additional_object_matches(schema: JsonObject, value: JsonObject) -> bool:
    """Return whether object values match an additional-properties schema."""
    additional = schema.get("additionalProperties")
    if is_json_object(additional):
        return all(schema_type_matches(additional, item) for item in value.values())
    return True


def _required_keys(schema: JsonObject) -> set[str]:
    """Return string keys required by an object schema."""
    required = schema.get("required")
    if not isinstance(required, list):
        return set()
    return {item for item in cast("list[object]", required) if isinstance(item, str)}


def _properties_match(
    schema: JsonObject, value: JsonObject, properties: JsonObject
) -> bool:
    """Return whether an object matches a properties schema."""
    if not _required_keys(schema).issubset(value.keys()):
        return False
    if schema.get("additionalProperties") is False and not set(value).issubset(
        properties.keys()
    ):
        return False
    for key, item_schema_value in properties.items():
        if key not in value or not is_json_object(item_schema_value):
            continue
        if not schema_type_matches(item_schema_value, value[key]):
            return False
    return True


def _object_matches(schema: JsonObject, value: object) -> bool:
    """Return whether a value matches an object schema."""
    if not is_json_object(value):
        return False
    properties = schema.get("properties")
    if not is_json_object(properties):
        return _additional_object_matches(schema, value)
    return _properties_match(schema, value, properties)


def _scalar_matches(kind: object, value: object) -> bool:
    """Return whether a value matches a scalar schema type."""
    if kind == "string":
        return isinstance(value, str)
    if kind == "boolean":
        return isinstance(value, bool)
    if kind == "integer":
        return is_plain_int(value)
    if kind == "number":
        return isinstance(value, (int, float)) and not isinstance(value, bool)
    if kind == "null":
        return value is None
    return True


def schema_type_matches(schema: JsonObject, value: object) -> bool:
    """Return whether a value matches the supported schema subset."""
    if "enum" in schema:
        return _enum_matches(schema, value)
    if "anyOf" in schema:
        return _any_of_matches(schema, value)
    kind = schema.get("type")
    if kind == "array":
        return _array_matches(schema, value)
    if kind == "object":
        return _object_matches(schema, value)
    return _scalar_matches(kind, value)


def test_stdout_records_match_schema(harness: Harness) -> None:
    """Verify stdout records conform to the schema."""
    worker_id = harness.start("schema seed")
    waited = harness.invoke("wait", worker_id, "--timeout", "5")
    assert waited.returncode == EXIT_SUCCESS, waited.stderr
    schema_result = harness.invoke("schema")
    assert schema_result.returncode == EXIT_SUCCESS, schema_result.stderr
    schema_rows = schema_result.json_lines()
    assert schema_rows
    schema_doc = schema_rows[0]
    records = object_field(schema_doc, "records")
    failures: list[str] = []
    for row in STDOUT_RECORDS:
        row_type = row.get("type")
        if not isinstance(row_type, str):
            failures.append(f"missing type: {row!r}")
            continue
        schema = records.get(row_type)
        if not is_json_object(schema):
            failures.append(f"no schema for {row_type}")
            continue
        if not schema_type_matches(schema, row):
            failures.append(f"invalid {row_type}: {row!r}")
    assert failures == []
