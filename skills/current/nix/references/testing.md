# Testing Nix Code

Read when writing checks, package tests, `lib` unit tests, or NixOS VM tests, or when debugging the Python test driver.

## Contents

- The testing pyramid
- Prove that a package works
- Upstream tests that fail in the sandbox
- `pkgs.testers.*` quick reference
- Library unit tests: `lib.debug.runTests`, nix-unit
- Complete NixOS VM test example
- Test driver method table
- Interactive mode, SSH backdoor, port forwarding
- System requirements (KVM, uid-range)
- Tests in CI, modules without VMs, home-manager, flake checks

## The testing pyramid

Cheapest first; prefer the highest level that actually exercises the failure you care about:

1. Pure evaluation: `lib.debug.runTests`, `builtins.throw` assertions in a `nix eval`. Milliseconds.
2. Evaluation with errors: `lib.evalModules` probing modules and their assertions without building anything.
3. Build-time checks: `runCommand` derivations, `testers.testEqualContents`, `installCheckPhase` inside a package build, `doCheck`/`checkPhase`.
4. `nix flake check`: builds all `checks.<system>` plus evaluates flake-level schema.
5. `passthru.tests`: attribute set of test derivations attached to a package, built by `nixpkgs-review --tests`; link NixOS tests via `passthru.tests = { inherit (nixosTests) myservice; }` ([linking-nixos-tests](https://nixos.org/manual/nixos/unstable/#sec-linking-nixos-tests-to-packages)).
6. NixOS VM tests: full-system integration, minutes each. Reserve for service interaction, boot, networking.

`installCheckPhase` runs after `fixupPhase` inside the package build itself; use it for `versionCheckHook`-style smoke tests that need the installed result. It is distinct from `checkPhase`, which runs before install. Hooks such as `versionCheckHook` are added to `nativeInstallCheckInputs` and require `doInstallCheck = true` ([stdenv.chapter.md](https://nixos.org/manual/nixpkgs/stable/#ssec-installCheck-phase)).

## Prove that a package works

A successful build shows only that the build finished. Choose the checks below that match what the package claims.

- **Use plain nixpkgs.** `nix-build` in a nixpkgs checkout also loads the user's `~/.config/nixpkgs`, so a personal overlay can supply a dependency that nixpkgs does not have. Turn both off:

  ```sh
  nix-build --arg config '{ }' --arg overlays '[ ]' -A <name>
  ```

  If a dependency exists only in a test overlay, report that the package does not evaluate in nixpkgs yet.
- **Run it on each platform in `meta.platforms`.** Run the installed program on real input, not only `--version`. List the platforms that you did not run.
- **Read the runtime closure.** `nix path-info -rsSh <store-path>` lists it with sizes. A compiler, source tree, or `-dev` output there is usually a leaked reference. Find its origin with `nix why-depends <store-path> <unwanted-path>`.
- **Check the CPU requirement.** Some compilers target the build machine or a recent CPU level by default. Set the generic target of the platform, then run the program on an older emulated CPU. `qemu-x86_64` comes from `qemu-user`:

  ```sh
  qemu-x86_64 -cpu Nehalem <program> <args>
  ```

  Nehalem has no AVX, so a program that needs it dies with an illegal instruction. The run covers only the code that it executes. To cover the rest, count AVX registers with `objdump -d <program> | grep -cE '%[yz]mm'`. A nonzero count can be harmless when the program selects code at run time.
- **Compare with the reference tool.** When a program claims compatibility with another, run both on the same input and compare standard output, standard error, and exit codes. Include cases that match, cases that match nothing, and errors. Two empty results prove little, so check that the matching cases print something.
- **Check the check.** Before you trust a zero count or an empty diff, run the same command on input that must give another result. A missing tool or a wrong path also produces nothing.

## Upstream tests that fail in the sandbox

Do not patch or skip a test until you know why it fails. Read the full log and list every failure, because a truncated log hides some of them. Then classify each one:

| Cause | Evidence | Action |
| --- | --- | --- |
| Sandbox | The test needs something that the sandbox lacks, and it passes once you supply that | Supply it, or substitute the path in the test source |
| Outdated test | The program behaves as documented or like the reference tool, and upstream has since changed the test | Use the upstream fix as a patch, or skip that test by name with a comment that links the upstream change |
| Real bug | The wrong behavior reproduces outside the sandbox with the installed program | Fix the package or report it upstream. Do not skip the test |

The Linux sandbox has `/bin/sh` but no `/usr/bin/env` and no other program in `/bin` or `/usr/bin`. It also has no network, no terminal, an unset locale, a `HOME` that does not exist, and few entries in `/etc`. `patchShebangs` fixes scripts that are in the source tree when it runs. It does not fix a path inside a test's code or a script that the test writes while it runs. Use `substituteInPlace --replace-fail` for those paths.

Rerun the whole suite after each fix. A failure that remains needs its own cause. To decide between an outdated test and a real bug, reproduce the case by hand with the package, the reference tool, and an upstream build if one exists.

When no reason fits, report the test as unexplained. Do not turn off the whole suite to hide it.

## pkgs.testers

All functions below live under `pkgs.testers` and return derivations that pass or fail at build time ([testers.chapter.md](https://nixos.org/manual/nixpkgs/unstable/#chap-testers)):

| Tester | Purpose |
|---|---|
| `testVersion { package; command?; version?; }` | runs the package's main program with `--version` (override with `command = "prog -V"`) and checks the version string appears as a whole word |
| `runCommand { name; script; nativeBuildInputs?; ... }` | build-time script test producing a fixed-output derivation, so it MAY access the network; re-runs whenever inputs change because the drv hash salts the output name |
| `runNixOSTest <test-module>` | run a NixOS VM test against this exact pkgs set; machine `nixpkgs.*` options become read-only |
| `nixosTest <test>` | older entrypoint for out-of-tree callers; in-tree tests go through `nixosTests` |
| `testBuildFailure drv` | derivation that builds only if `drv` fails; loose check, failure could be anything |
| `testBuildFailure' { drv; expectedBuilderExitCode?; expectedBuilderLogEntries?; script?; }` | strict variant asserting the exit code and exact log entries; prefer this one |
| `testEqualContents { assertion; actual; expected; }` | compares two paths' contents with diffoscope |
| `testEqualDerivation a b` | asserts two derivations produce identical output |
| `testEqualArrayOrMap` | compares bash arrays or associative arrays produced by setup hooks or shell functions |
| `shellcheck` | run shellcheck over a derivation's shell scripts |
| `shfmt` | check formatting of shell scripts |
| `invalidateFetcherByDrvHash <fetcher> <args>` | salts the fetcher's output name with the derivation hash so fixed-output hashes are re-fetched; the standard pattern for testing `fetchurl`/`fetchFromGitHub` hashes |
| `lycheeLinkCheck` | check hyperlinks in a derivation output with lychee |
| `modularServiceCompliance` | compliance suite for modular-service manager integrations |

`invalidateFetcherByDrvHash` takes the fetcher function and its arguments, not the fetched path:

```nix
passthru.tests.fetch = testers.invalidateFetcherByDrvHash fetchFromGitHub {
  owner = "example";
  repo = "example";
  rev = "v1.0";
  hash = lib.fakeHash;
};
```

Building that derivation ignores the cached FOD and re-fetches, catching hash rot.

## Library unit tests

`lib.debug.runTests` evaluates a suite of `{ expr; expected; }` attrsets and returns a list of failures (empty = pass); typically wrapped in `runCommand` or evaluated with `nix eval` ([lib/debug.nix](https://github.com/NixOS/nixpkgs/blob/master/lib/debug.nix)). Test names must start with `test` or be listed in a `tests` attribute, otherwise they are silently skipped.

```nix
# tests.nix
let
  lib = import <nixpkgs/lib>;
in
lib.debug.runTests {
  testConcatStrings = {
    expr = lib.concatStringsSep "," [ "a" "b" ];
    expected = "a,b";
  };
}
```

Run `nix-instantiate --eval --strict tests.nix`. It prints `[ ]` when all tests pass. It exits 0 even when tests fail, so CI must check the output or use nix-unit.

For larger suites use [nix-unit](https://github.com/nix-community/nix-unit), packaged in nixpkgs as `nix-unit`. Tests are the same `{ expr; expected; }` pairs exposed as any flake output attribute, run with `nix-unit --flake '.#libTests'`. Beyond `runTests` it adds `expectedError.type` and `expectedError.msg` (regex) for testing that evaluation errors fire; valid types include `ThrownError`, `AssertionError`, `TypeError`, `EvalError` ([errors.md](https://github.com/nix-community/nix-unit/blob/main/doc/src/examples/errors.md)).

## Complete NixOS VM test example

Tests are modules evaluated by `runTest`/`pkgs.testers.runNixOSTest` ([writing-nixos-tests](https://nixos.org/manual/nixos/unstable/#sec-writing-nixos-tests)):

```nix
# save as test.nix; build out-of-tree with:
# nix-build -E 'with import <nixpkgs> {}; testers.runNixOSTest ./test.nix'
{ lib, ... }:
{
  name = "example-service";

  nodes = {
    server = { pkgs, ... }: {
      services.nginx = {
        enable = true;
        # Without a virtual host, nginx opens no port.
        virtualHosts."server".locations."/".return = "200 'ready'";
      };
      networking.firewall.allowedTCPPorts = [ 80 ];
    };
    client = { ... }: { };
  };

  # Applies to every machine, VM and container:
  # defaults.networking.firewall.enable = false;

  testScript = ''
    start_all()
    server.wait_for_unit("nginx.service")
    server.wait_for_open_port(80, timeout=60)
    client.succeed("curl --fail http://server/ | grep ready")
  '';
}
```

Key structure facts:

- `nodes.<name>` are QEMU VMs; `containers.<name>` are `systemd-nspawn` containers (since NixOS 26.05; faster startup, share the host kernel, need extra daemon settings). Both are full NixOS modules.
- `wait_for_*` methods retry for 15 minutes by default. Pass `timeout=<seconds>` so that a broken test fails quickly.
- Machines on the same test VLAN reach each other by hostname (`server`, `client`). Multi-node networking needs no extra config.
- `defaults` applies to all machines, `nodeDefaults` to VMs only, `containerDefaults` to containers only.
- Containers cannot test kernel features, systemd namespacing options like `ProtectSystem`, specialisations, or setuid binaries; use a VM for those ([writing-nixos-tests](https://nixos.org/manual/nixos/unstable/#sec-nixos-test-vms-vs-containers)).
- `extraPythonPackages = p: [ p.requests ];` adds Python packages available inside `testScript`.
- `enableOCR = true;` enables OCR-based `wait_for_text` (costs build closure).
- `skipTypeCheck = true;` skips the `ty` type check of the Python test script; `skipLint` skips the ruff lint. Both run by default during the driver build; do not commit them enabled.
- In-tree tests (`nixos/tests/all-tests.nix`) run with read-only pkgs and `nix.enable = false` by default; opt out per-test with `node.pkgsReadOnly = false`.
- `interactive.sshBackdoor.enable = true` only affects interactive runs.
- Out of tree, invoke with `pkgs.testers.runNixOSTest ./test.nix` or pass an attrset. Useful outputs: the derivation itself, `.driver` (non-interactive driver), `.driverInteractive` (REPL), `.nodes` (evaluated machine configs for debugging).

## Test driver method table

Methods on machine objects inside `testScript` (Python, runs in the driver VM context) ([machine/__init__.py](https://github.com/NixOS/nixpkgs/blob/master/nixos/lib/test-driver/src/test_driver/machine/__init__.py)):

| Method | Effect |
|---|---|
| `start()` / `start_all()` (global) | boot machines; machines also start implicitly on first use |
| `shutdown()`, `wait_for_shutdown()` | power off / await poweroff |
| `succeed(*cmds)` | run shell commands, fail test unless all exit 0; returns combined stdout |
| `fail(*cmds)` | inverse: all commands must exit non-zero |
| `execute(cmd)` | run command, return `(exitcode, stdout)` without asserting |
| `systemctl(cmd, user?)` | run systemctl, returns `(status, output)` |
| `wait_for_unit(unit, user?)` | block until a systemd unit is active |
| `start_job(name, user?)` / `stop_job(name, user?)` | start/stop a systemd unit |
| `wait_until_succeeds(cmd)` / `wait_until_fails(cmd)` | retry until condition |
| `wait_for_file(path)` / `wait_for_open_port(port)` / `wait_for_closed_port(port)` / `wait_for_open_unix_socket(path)` | wait on filesystem/network state |
| `wait_until_tty_matches(tty, regex)` | match virtual console text |
| `get_unit_info(unit)`, `get_unit_property(unit, prop)`, `require_unit_state(unit, state)` | inspect systemd state |
| `copy_from_machine(src, target_dir)` / `copy_from_vm(...)` | pull files out of the guest into `$out` |
| `copy_from_host(src, dst)` | push files into the guest |
| `screenshot(name)`, `get_screen_text()`, `wait_for_text(regex)` (needs `enableOCR`) | screen interaction for graphical tests |
| `send_key(key)`, `send_chars(chars)`, `wait_for_window(name)` | X11/keyboard interaction |
| `send_monitor_command(cmd)`, `wait_for_qmp_event(...)` | QEMU monitor/QMP control |
| `sleep(secs)` | explicit sleep; prefer retry-based waits |
| `console_interact()` | attach to machine console interactively (interactive runs only) |
| `nested("msg")` context manager | log grouping |

Under the variable `t`, all assertions of `unittest.TestCase` are available (for example `t.assertIn("Linux", machine.succeed("uname"))`). Machine names that are invalid Python identifiers get underscores: `nodes.machine-a` becomes `machine_a`.

Removed/deprecated: `shell_interact()` is deprecated in NixOS 26.11 and removed in 27.05pre ([rl-2705](https://github.com/NixOS/nixpkgs/blob/master/nixos/doc/manual/release-notes/rl-2705.section.md)); use the SSH backdoor instead. `testScript` is Python 3.

## Interactive mode and SSH access

```shell
nix-build . -A nixosTests.login.driverInteractive
./result/bin/nixos-test-driver
```

Then in the REPL: `start_all()`, `test_script()` (run the whole script, drop back into REPL after), `machine.succeed("...")`, `dump_machine_ssh()`. Container-based tests need `sudo` to run interactively ([running-nixos-tests-interactively](https://nixos.org/manual/nixos/unstable/#sec-running-nixos-tests-interactively)).

SSH backdoor (root login, empty password, over vsock):

```nix
{
  interactive.sshBackdoor.enable = true;
}
```

The driver prints per-machine commands like `ssh -o User=root vsock-mux//tmp/<tmpdir>/machine_host.socket`; requires `systemd-ssh-proxy` support in the client ssh config (enabled by default on NixOS 25.05+, configure it yourself elsewhere). During an interactive run, `dump_machine_ssh()` reprints them.

Port forwarding single-VM tests without the backdoor: `QEMU_NET_OPTS="hostfwd=tcp:127.0.0.1:2222-:22" ./result/bin/nixos-test-driver`.

## System requirements

- QEMU VM nodes need `kvm` in `system-features` of the builder (auto-detected locally) or `apple-virt` on macOS builders (auto-detected since Nix 2.19). Remote builders must declare them explicitly via `supportedFeatures` ([running-nixos-tests](https://nixos.org/manual/nixos/unstable/#sec-running-nixos-tests-requirements)). Tests compute their own `requiredSystemFeatures` from which machine types they contain: `kvm` when VMs are present, `uid-range` when containers are present, `devnet` when both are present, `nixos-test` always.
- `systemd-nspawn` containers need daemon settings: `nix.settings.auto-allocate-uids = true`, `extra-system-features = [ "uid-range" ]`, experimental features `auto-allocate-uids` and `cgroups`; bridging containers and VMs on one VLAN additionally needs `extra-sandbox-paths = [ "/dev/net" ]`.
- macOS hosts need a Linux builder (`nix.linux-builder.enable` under nix-darwin); tests run on the Linux builder.

## CI, eval-only module tests, home-manager, flake checks

CI patterns:

- GitHub Actions: `nix build .#checks.x86_64-linux.<name>` after installing Nix with KVM available (Ubuntu runners expose `/dev/kvm`). For large job matrices use `nix-eval-jobs --flake` (newline-delimited JSON, `--gc-roots-dir` prevents GC races, `--check-cache-status` adds a `cacheStatus` field) or `nix-fast-build --skip-cached` to build only cache misses.
- Hydra: expose tests in flake `checks` or `hydraJobs`.
- Bound the runtime: tests default to a one hour timeout; set `globalTimeout` in the test module to fail fast in CI.

Testing modules without a VM: evaluate with `lib.evalModules` and compare values from `config`. `assertions` and `warnings` are NixOS options, so a module that sets them needs `lib.nixosSystem` or stub declarations:

```nix
# module-test.nix
let
  lib = import <nixpkgs/lib>;
  eval = lib.evalModules {
    modules = [
      ./my-module.nix
      { services.example.enable = true; services.example.port = 80; }
    ];
  };
in
lib.debug.runTests {
  testPort = {
    expr = eval.config.services.example.port;
    expected = 80;
  };
}
```

To test that a NixOS assertion fires, inspect the data instead of the failure: check that `builtins.filter (a: !a.assertion) config.assertions` contains the expected message. Only `system.build.toplevel` turns a failed assertion into an error.

Testing home-manager modules: home-manager has its own lightweight NMT framework in its `tests/` directory: a test is a Nix file with home-manager configuration plus an `nmt.script` of shell assertions like `assertFileExists` and `assertFileContent` against the generated `home-files` output ([tests.md](https://github.com/nix-community/home-manager/blob/master/docs/manual/contributing/tests.md)). Out of tree, evaluate with `lib.evalModules` against home-manager's module list, or run real activation in a NixOS VM test with `home-manager` as a NixOS module. See home-manager-darwin.md.

Flake checks per system: iterate systems explicitly; do NOT evaluate Linux-only tests on `aarch64-darwin`:

```nix
checks = nixpkgs.lib.genAttrs [ "x86_64-linux" "aarch64-linux" ] (system:
  let pkgs = nixpkgs.legacyPackages.${system}; in {
    my-test = pkgs.testers.runNixOSTest ./test.nix;
  });
```

`nixos-rebuild build-vm` builds a VM of the current system closure (`system.build.vm`), unrelated to the test driver but handy for manual experimentation; note it uses `virtualisation.vmVariant` overrides, so the VM is not identical to the deployed system.
