# Separate Before Serializing Shared State

When concurrent actors might write the same file, branch, key, or object, first ask whether they need one shared object or are publishing independent facts. Default to giving each actor its own file, key, branch, or state directory, and merge only where the state is read. Two workers writing their own field into one `state.json` is still shared mutation. Separate files such as `indexer-state.json` and `metrics-state.json` are not shared mutation.

Only when one shared write target is a real invariant, serialize access structurally: use a lockfile, a single writer, sequential phases, or compare-and-swap. Instructions are not concurrency control. Before accepting that you need a lock, check again whether the write target can be separate.
