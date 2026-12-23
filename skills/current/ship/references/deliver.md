# Deliver and confirm

1. Re-read the change's current head, base, checks, and integration state. If the patch changed since verification, verify the affected behavior again. Required live protection changes or missing approvals are blockers to report, never auto-bypass.
2. Local route delivery:
   - Identify the verified remote and target ref (do not assume `main`). Fetch the remote target ref (`git fetch <remote>`).
   - Require a clean target checkout before integrating. Preserve unfamiliar changes from other actors; never reset, stash, or switch checkouts under other actors.
   - Create task and content commits with `autommit` bare before integration. Git owns normal merge operations and conflict completion; do not invoke `autommit` in an active merge.
   - In the integration owner's checkout, integrate the candidate change against the fetched target (fast-forward or Git merge), resolve any conflicts, complete the merge with Git, and verify the combined tree with affected checks.
   - Publish normally with `git push <remote> <target>` without force.
   - After pushing, explicitly fetch the verified remote and re-read the target ref (`git fetch <remote>` and inspect `<remote>/<target>`) to confirm candidate inclusion against fresh remote state, rather than trusting a stale local tracking ref.
   - If the remote advanced during integration or push, stop, refetch, reintegrate against the new remote tip, repeat affected checks, and retry normal push. Never force-push.
   - Direct pushes have no PR watcher target. When remote CI is an expected delivery check, in T3 delegate the bounded read-only CI wait to a runner child (whose completion wakes the parent) instead of creating a fake PR, polling in the parent, or treating publication as green CI.
3. Pull request route delivery:
   - If expected checks and reviews already pass for the current head, merge immediately with an exact-head guard when Deliver is authorized. For Prepare, report merge-ready without merging. Do not register a watcher just to wait for a new event on an already-ready PR.
   - In T3 Code: if server rules enforce expected checks, queuing authorized exact-head auto-merge and calling `watch_pull_request` is allowed. When the server does not enforce expected checks (such as optional PRs without required status rules), do not queue auto-merge before checks pass, because it merges immediately; watch until expected current-head checks and reviews pass, then execute the exact-head merge after app wake. If auto-merge is unsupported, watch readiness passively, release the turn, and run exact-head merge after wake. On wake, diagnose and fix failures, re-verify, confirm merge, and unwatch the PR. Do not run blocking CLI polling and `watch_pull_request` concurrently.
   - Outside T3 passive waits (or on harnesses without durable wake): invoke the merge command `uv run --script <skill-dir>/scripts/cli.py <number>`. Wait within the task or use the harness completion-notification mechanism until it exits. Queued or pending is not delivered.
   - Ordinary dependent PRs merge bottom-up after each parent reaches the target; verify the child's live base before merging. Native stacks follow the GitHub skill's stack merge workflow within authorized layers.
4. Confirm remote integration: confirm the change reached the remote target branch. Inspect post-integration checks. Report a post-integration failure as a delivery problem rather than concealing it.
5. Verify automatic issue closure. Close the linked issue only when its acceptance criteria are fully resolved and closure is authorized by the request. Keep partially resolved issues open with an accurate note. Never claim a closed PR without a merge solved the issue.
6. Local branch cleanup: the merge command cleans up its authorized ordinary target branch and optional worktree. For local route delivery or other merged branches, follow the cleanup rules below.
