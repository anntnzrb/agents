# Cleanup tools snapshot, 2026-12-25

Dated evidence for `MAINTENANCE.md`. Agents that clean a machine do not need this file.

| Tool | Environment | Observed |
| --- | --- | --- |
| Mole 1.78.0 | macOS 27.2.1, arm64, agent shell over SSH, no Full Disk Access, no `sudo` | `clean`, `purge`, `installer`, and `optimize` previews exit `0`. The real `clean` started without a prompt, skipped the system section and the Trash, removed 311 items (8.37 GB), and logged two failures. Free space rose by 10.3 GB. |
| Mole 1.78.0 | Same run, Firefox open | The Firefox cache went from 979 MB to 3 MB. The log shows only `FAILED ... Firefox/Profiles (error)`. |
| Mole 0.11.0-linux | NixOS 26.05, x86-64, release archive, passwordless `sudo` | The preview listed the Trash and the journal. With `Trash` and `Journal logs` in the whitelist, both showed `whitelist` and stayed. The label `Journal logs older than 2 weeks` protected nothing. npm caches were skipped because the process state was unknown. |
| Czkawka 12.0.2 | Linux x86-64, release binary | Every Czkawka row in the fact table, on disposable files |
| Czkawka 12.0.2 | macOS through `brew exec` | The first call installed 58 formulas and exited `1` after a failed post-install step. Later calls worked. `brew uninstall czkawka` also removed the added dependencies. |
| RBU 0.7.0 | None | Read from source only |
| Homebrew, Nix | See above | Homebrew had Czkawka 12.0.2 and Mole 1.78.0. The pinned nixpkgs had Czkawka 11.0.1, which was not run. |
