# Make Operations Idempotent

Design every state-changing operation to converge to the correct state no matter how many times it runs or where the previous run stopped.

Derive each step from the state that exists, not from what the previous run meant to do. Read the current state, compare it to the goal, and apply only the difference. A repeated step then finds nothing left to do.

Anything a run leaves behind, such as a lock, a temporary file, a half-written record, or a claimed job, must be recognizable as stale by the next run. Judge staleness by evidence that holds no matter where the previous run stopped. A marker that the next run cannot judge turns every crash into manual cleanup. Write to a temporary path and rename it into place, or compare artifacts by content instead of creation order.

Test three cases: two runs in a row, a crash at every possible point, and convergence to the same end state on re-execution. If the result depends on leftover state, add a reconciliation step.
