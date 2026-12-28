# Pi gateway checks

Set `PI_OFFLINE=1` to suppress network discovery even when the cache has expired. The gateway catalog and models.dev metadata have separate caches under `$XDG_CACHE_HOME/agents/`. A missing model can survive a transient listing gap across restarts.

If a model lacks reasoning levels, check the gateway's advertised efforts first. The gateway can clamp unsupported values. A provider-wide request dialect loses model-specific thinking controls.

## Isolated RPC check

Invoke the installed Pi binary directly with a separate `PI_CODING_AGENT_DIR`,
not the sync-managed `pi` wrapper. Never pass a temporary `XDG_CACHE_HOME` to a sync-managed launcher:
reconciliation can rewrite shared tool launchers to paths inside that temporary cache.
In a fresh RPC session with an empty cache, send `get_available_models` as the first command. Confirm
that the expected models have provider `cliproxy`, then select one by that provider and inspect
`get_state`.
