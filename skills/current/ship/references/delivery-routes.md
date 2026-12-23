# Delivery routes

Select the delivery route based on ownership and project policy:

- Default route: in repositories you own or maintain where project policy permits, default to local trunk integration and a normal direct push.
- Pull request route: use a PR only when PR or Prepare is explicitly requested, for external contributions, when an existing relevant PR is already open or requested, or when project policy requires PRs. Never silently abandon an existing requested PR.
- Direct work on the current target checkout is allowed only when safe and uncontended per project rules. When concurrency warrants, isolate tasks on a dedicated branch or worktree.
