# Correctness and Boundaries

Use static types in the core and validate untrusted input at the boundary.

## Quality gates for new projects

Add the development tools from the project root.

```bash
uv add --dev ty ruff pytest
uv run ty check
uv run ruff check .
uv run ruff format --check .
uv run pytest
```

Start with ty's default rules. Add a rule under `[tool.ty.rules]` when the project needs to enforce it. See the [ty rules guide](https://docs.astral.sh/ty/rules/).

Use Ruff's `ANN` rules to require annotations and flag explicit `Any` in function signatures. Basedpyright's `reportAny` also flags downstream use of inferred `Any`. Preserve that check in projects that already require it. Keep third-party `Any` at the boundary and narrow or validate it before use.

## Boundary validation

Known JSON shape → static types:

|Shape|Prefer|
|---|---|
|object with fixed keys|`TypedDict`|
|fixed field value|`Literal`|
|small variant set|discriminated union (`kind` / `type` tag)|

Bytes or JSON crossing a boundary → runtime validators:

|Need|Tool|
|---|---|
|fast typed decode/encode and lightweight structs|`msgspec`|
|richer validation, aliases, or an existing Pydantic API|`pydantic`|

Exactly one boundary tool per edge. Parse once, normalize once → plain typed objects for the app.

## Prohibitions

- NEVER use `Any` in annotations or `dict[str, Any]` for known payloads.
- NEVER keep `BaseModel` or `Struct` objects in core business logic.
- NEVER validate every function argument at runtime.
- NEVER silently coerce bad input with ad hoc `str()`, `int()`, or defaulting chains.
- NEVER stack multiple validation libraries on one edge.

## Tiered quality gates

Choose the smallest gate matching project shape:

|Project shape|Baseline gate|Add when needed|
|---|---|---|
|small library or CLI|type checker, Ruff lint and format, pytest||
|API or service with external input|baseline + boundary tests|schema fixtures for request/response shapes|
|parser / transformer / serializer|baseline + boundary tests|targeted Hypothesis properties|
|legacy codebase|the project's configured checks|boundary tests where inputs or contracts change|
