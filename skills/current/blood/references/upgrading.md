# Upgrade Blood

Blood makes no compatibility promise before 1.0. Batch upgrades instead of following every release.

1. Record the project's current compiler version before changing its pin. Read each intervening [release](https://github.com/anomalyco/blood/releases), including its `UPGRADE.md` and `api-diff.txt`. Check for miscompiles as well as API changes.
2. Install the target compiler through the machine's tool manager. If machine configuration owns Blood, change it there and skip `blood update`. Run `blood guide upgrading` with the target compiler for its migration rules.
3. Select the target compiler for the migration with `BLOOD_TOOLCHAIN=X.Y.Z`. Confirm it with `doctor`. For dependencies with `source: .Blood`, run `blood pkg update` and review the lockfile before rewriting code.
4. On Linux or macOS, preview bundled migrations with `blood rewrite --to X.Y.Z --from A.B.C`, where `A.B.C` is the original version. Review the preview. Apply it from a clean Git tree with the same command plus `--apply`. If a migration stops at an intermediate release, follow its notes before continuing. Windows users must run rewrites on Linux or macOS.
5. Check the manifest. A full `--to` migration can update the pin. Resolve any deferred changes before using `blood toolchain use X.Y.Z` to set a remaining pin. Remove the temporary compiler override and confirm the project selects the target version with `doctor`.
6. Run the finish gate on every package and `check-script` on every script. Run `verify` and follow `MAINTENANCE.md` if a recipe fails.
