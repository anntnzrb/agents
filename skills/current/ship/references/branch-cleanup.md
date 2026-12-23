# Clean up merged local branches

Run this phase only for Deliver or Cleanup. Honor user and project approval requirements before deletion. Restrict cleanup to the resolved repository. Outside the merge command's authorized target cleanup, do not delete remote branches or remove worktrees.

1. Fetch the verified remote's default branch before evaluating candidates. Use its remote-tracking ref, not a stale local `main`. If the fetch fails, report cleanup as blocked.
2. Inspect local branch tips, upstreams, and `git worktree list --porcelain`. Exclude the default branch, protected branches, and branches checked out in another worktree. Report worktree-bound skips with their checkout paths.
3. Prove each candidate's current tip is merged. For history-preserving merges, require `git merge-base --is-ancestor <local-tip> <remote-default-ref>` to succeed. A deleted upstream or matching branch name is not merge evidence.
4. For squash or rebase merges, verify a merged PR in the same repository whose base is the default branch and whose recorded head SHA equals the current local tip. Require its merge commit to be an ancestor of the fetched default branch. If that evidence is unavailable or the branch has later commits, preserve the branch and report why.
5. Before deleting the current branch, require a clean checkout, including untracked files. Switch to the local default branch and update it only with a fast-forward from the fetched default branch. If switching or fast-forwarding fails, preserve the branch. Never stash, reset, or discard work to enable cleanup.
6. Recheck the candidate tip and worktree occupancy immediately before deletion. Prefer `git branch -d -- <branch>`. Git checks the upstream or current HEAD, which can differ from the fetched default branch. If Git rejects deletion as not fully merged, use `git branch -D -- <branch>` only after repeating the ancestry proof from step 3 or the exact-tip merged PR proof from step 4, with required approvals. Preserve branches when deletion fails for another reason.
7. Verify deleted refs are absent. Report deleted branches and skipped candidates with their reasons. Repeated cleanup must leave surviving work intact.
