---
name: eval-packages
condition:
  - '\b(?:pip3?|uv\s+pip)\s+(?:install|uninstall)\b'
scope:
  - tool:eval
  - tool:bash
interruptMode: never
description: Keep OMP kernel dependency recovery scoped to the failing environment and authorized changes
---

This match grants no permission to change an environment. Preserve read-only and discussion mode. Get approval if the task does not authorize the change.

Only repair an actual kernel failure or an explicitly requested environment issue. Confirm the interpreter and package first. Quoted errors, project failures, and incompatible APIs do not establish a missing kernel dependency.

For an authorized Python repair, run `uv pip install --python <kernel-python> <package>` in Bash against the actual kernel. Change only the required package. Never upgrade everything or create a global JavaScript environment as a fallback. Use only runtimes supported by the tool schema.

Retry the failed cell or import. Preserve kernel state unless a reset is required, and account for any lost state.
