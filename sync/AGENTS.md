# AGENTS.md

Follow the [module boundaries](ARCHITECTURE.md) and [development workflow](../docs/sync/development.md). Support macOS, Linux, and native Windows. Keep wrapper generation here. Do not duplicate it in Rice.

## Managed Tool Contract

Use the upstream executable name and pass generated configuration explicitly.

## Model Catalog Contract

Prefer native harness discovery. Live providers decide availability and models.dev supplies metadata. Keep shared caches harness-independent and avoid per-harness serializers.

## Launch Wrapper Contract

Preserve [cached and cold launch behavior](../docs/sync/sync.md#launch-behavior). Reconcile wrappers before manual sync returns. Remove stale wrappers only when both the marker and ownership record match. Preserve unmanaged conflicts.

## Validation

Run the [sync gates](../docs/sync/development.md#run-checks) for implementation changes.

Keep tests deterministic, isolated, and focused on observable contracts. For docs-only edits, skip sync execution unless invocation behavior changed.
