# Upgrade Blood

Blood makes no compatibility promise before 1.0. Batch upgrades instead of following every release.

1. Read `UPGRADE.md` for every release between the old and the new version, not only the newest. Each release bundles its own copy, and all of them are at `https://github.com/anomalyco/blood/releases`. Look for miscompile fixes too: they are a reason to leave a version.
2. Search `api-diff.txt`, next to `UPGRADE.md`, for the functions the project uses.
3. Install the new version through whatever manages the machine's tools. If the machine configuration owns Blood, change it there and do not run `blood update`.
4. Change the pin with `blood toolchain use X.Y.Z`. A newer compiler can refuse an old pin; the error names the oldest version it allows. `BLOOD_TOOLCHAIN=X.Y.Z` runs the old compiler for one command.
5. Run `blood pkg update` when the project uses Blood's own packages. They are locked to the compiler's release.
6. If the release notes name a syntax change, preview the automatic rewrite with `blood rewrite --pass NAME`, then add `--apply`.
7. Run the finish gate on every package and `check-script` on every script. Fix the first error first, because later ones often follow from it.
8. Run `verify`. If it fails, follow `MAINTENANCE.md`.
