# NixOS System Configuration and Operation

Read when writing or changing a NixOS system configuration, running `nixos-rebuild`, upgrading releases, or configuring users, networking, bootloaders, services, or containers. NixOS 26.11 is current stable (released 2026-12-03); 26.05 is end of life 2026-12-31.

## Contents

- nixos-rebuild
- Entrypoints and stateVersion
- Release upgrades
- What happens on switch
- systemd services and timers
- Users
- Networking
- SSH and bootloaders
- Nix daemon settings and auto upgrade
- Containers
- Foreign binaries
- Impermanence
- Secure boot
- perlless and recovery

## nixos-rebuild

The current implementation is the Python rewrite (formerly `nixos-rebuild-ng`, now the only `nixos-rebuild` in nixpkgs). Subcommands and their effects ([manual](https://nixos.org/manual/nixos/stable/#sec-changing-config)):

| Subcommand | Effect |
|---|---|
| `switch` | build, activate, make boot default |
| `boot` | build, make boot default, activate on next reboot only |
| `test` | build, activate, boot menu unchanged (reboot reverts) |
| `build` | build only, leaves `./result` symlink; no root needed |
| `dry-build` | print what store paths would be built or downloaded, build nothing (`dry-run` aliases it) |
| `dry-activate` | build, print what activation would do (e.g. restarted units); list not guaranteed complete |
| `build-vm` | build QEMU VM script at `result/bin/run-*-vm` (persistent root in `./<hostname>.qcow2`, host store shared read-only via 9P); `build-vm-with-bootloader` exercises the real bootloader |
| `build-image` | build a disk image variant via `--image-variant` (e.g. `proxmox`); omit the flag for a variant list |
| `edit` / `repl` | open `configuration.nix` in `$EDITOR` / the configuration in `nix repl` |
| `list-generations` | list generations like the boot menu; `--json` for machine-readable output |

Key flags:

- `--flake <uri>#<name>`: build `nixosConfigurations.<name>` from a flake; a bare `--flake` uses the directory containing the target of the symlink `/etc/nixos/flake.nix` (a flake in `./flake.nix` is picked only when referenced explicitly, e.g. `--flake .`). Omit `#<name>` to use the machine's hostname.
- `--target-host [<user>@]<host>`: activate on a remote machine over SSH. `--build-host <host>`: build on a remote machine and copy back. `NIX_SSHOPTS` passes SSH options.
- `--elevate {none,sudo,run0}`: elevation method for activation, which allows deploying as non-root. `--sudo` aliases `--elevate=sudo`; `--ask-sudo-password` aliases `--elevate=sudo --ask-elevate-password` (prompts locally, pipes the password to `sudo --stdin`); deprecated `--use-remote-sudo` means `--elevate=sudo`. `run0` uses systemd polkit elevation: with `--ask-elevate-password` the elevating machine must set `system.tools.nixos-rebuild.enableRun0Elevation = true`.
- `--no-reexec`: by default nixos-rebuild builds `config.system.build.nixos-rebuild` from the current channel or flake and re-executes it, so it runs with the latest bug fixes; this flag disables that.
- `--rollback`: skip building and revert to the generation before the current generation of `/nix/var/nix/profiles/system`. Combine with `switch` or `boot`. `--diff` prints the closure diff against `/run/current-system` after building (same as `nix store diff-closures`); works with `build`, `boot`, `test`, `switch`.
- `--specialisation <name>` / `-c`: activate a specialisation (the `specialisation.<name>` NixOS option) instead of the base system; plain `switch`/`test` always activate the unspecialised base system.
- `--upgrade` / `--upgrade-all`: update the `nixos` channel (or all channels) before rebuilding; channels only, irrelevant with flakes.
- `--store-path <path>`: activate a pre-built system closure (must contain `nixos-version` and `bin/switch-to-configuration`), skipping evaluation and build; only valid with `switch`, `boot`, `test`, `dry-activate`; mutually exclusive with `--rollback`, `--flake`, `--file`, `--attr`, and `--build-host` is ignored.
- `--file <path>` / `--attr <attr>` (`-f`/`-A`): build from a non-flake nix file exposing a NixOS system; `--attr` without `--file` uses `system.nix` in the current directory, the `<nixos-system>` search path, or `/etc/nixos/system.nix`.
- `--profile-name <name>` / `-p`: use a separate system profile; GRUB shows each profile as a submenu.
- `--use-substitutes`: passes `--use-substitutes` to each `nix copy` invocation, so it only matters with `--target-host` or `--build-host`; useful when the target downloads faster from cache.nixos.org than from the build host. `--install-bootloader` forces bootloader reinstallation; `--builders ""` disables remote builders.
- `--target-host` activation honors `nixpkgs.crossSystem` over the target's actual architecture, so crossSystem MUST match the target.

Safe change workflow for a non-trivial change:

```console
$ nixos-rebuild build --flake .#<host>          # build only, no root needed
$ nix store diff-closures /run/current-system ./result   # or: nvd diff, --diff
$ sudo nixos-rebuild test --flake .#<host>      # activate, boot default unchanged
$ sudo nixos-rebuild switch --flake .#<host>    # commit as boot default
# if it breaks: sudo nixos-rebuild switch --rollback, or pick the old generation in the boot menu
```


## Entrypoints and stateVersion

Three entrypoints are auto-detected in order: `/etc/nixos/flake.nix` (flake), `/etc/nixos/system.nix`, `/etc/nixos/configuration.nix` (classic channels). `system.nix` was added in 26.05 as a channel-free non-flake entrypoint evaluating to a NixOS system derivation or an attrset of them ([26.05 release notes](https://nixos.org/manual/nixos/stable/release-notes.html#sec-release-26.05-highlights)). Canonical flake entrypoint:

```nix
{
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.11";
  outputs = { nixpkgs, ... }: {
    nixosConfigurations.<hostname> = nixpkgs.lib.nixosSystem {
      system = "x86_64-linux";
      modules = [ ./configuration.nix ./hardware-configuration.nix ];
    };
  };
}
```

`system.stateVersion` records the NixOS release the system was first installed with. It is NOT a version selector: modules use it to gate stateful default changes (data directory layouts, PostgreSQL default version, etc.). Changing it does not upgrade anything and can break stateful services by switching their defaults; set it once at install time and never bump it.

## Release upgrades (26.05 to 26.11)

Checklist: read the [26.11 release notes](https://nixos.org/manual/nixos/stable/release-notes.html) backward-incompatibilities section first; do NOT change `system.stateVersion`; move the flake input or channel to the new release (`nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.11"` or channel `https://channels.nixos.org/nixos-26.11`, then `nix flake update nixpkgs` or `nixos-rebuild --upgrade`); upgrade with `nixos-rebuild boot` first, reboot, then `switch` after confirming the boot works; update home-manager/nix-darwin inputs to the matching release branch in the same commit.

Channel choice ([wiki channel branches](https://wiki.nixos.org/wiki/Channel_branches)):

| Channel | Content |
|---|---|
| `nixos-26.11` | stable, passes NixOS VM tests; recommended |
| `nixos-26.11-small` | stable, fewer tests, faster security updates for servers |
| `nixos-unstable` | master passing full NixOS tests |
| `nixos-unstable-small` | master, server-oriented subset |
| `nixpkgs-unstable` | master passing only nixpkgs package tests; use for non-NixOS |

The `nixpkgs-<version>-darwin` channels were removed in 26.11; use `nixpkgs-<version>` instead. The `nixexprs.tar.xz` channel tarball is discontinued with 27.05 (after 2027-12-31); use `nixexprs.tar.zst` when pinning channel tarballs as flake inputs ([nixpkgs 26.11 release notes](https://nixos.org/manual/nixpkgs/stable/release-notes.html)).

Breaking changes affecting many configurations (per release notes, verify against your own usage):

- 26.05: [stage 1 initrd became systemd-based by default](https://nixos.org/manual/nixos/stable/release-notes.html#sec-release-26.05-highlights); `/dev/root` no longer exists; LUKS users must ensure `fileSystems."/".device` is `/dev/mapper/<name>` matching `boot.initrd.luks.devices.<name>`.
- 26.11: scripted stage 1 removed entirely; the `boot.initrd.systemd.enable` option was removed and systemd stage 1 is unconditional ([26.11 notes](https://nixos.org/manual/nixos/stable/release-notes.html#sec-release-26.11-incompatibilities)). Do not set it in any configuration.
- 26.05: `fileSystems.<name>.fsType` no longer has a default; set it explicitly on every entry. `iw` and `wirelesstools` no longer auto-installed with wireless networking; `linux_hardened` and `linux-rt` kernels removed; `profiles/hardened` module removed; `post-resume.target` removed.
- 26.11: default PostgreSQL for new installations (`system.stateVersion >= 26.11`) is v18.
- 26.11: `security.acme` moved to `lego` 5.x: `keyType` default changed `ec256` to `ec384` (regenerates all certificates), `accountKeyType` is now separate (set it to the old custom `keyType` value to keep the existing account), `dnsPropagationCheck` split into `dnsAuthoritativePropagationCheck` and `dnsRecursivePropagationCheck`, `lego renew` replaced by the renewal mode of `lego run` ([26.11 notes](https://nixos.org/manual/nixos/stable/release-notes.html#sec-release-26.11-incompatibilities)). Also in 26.11: `boot.vesa` removed; podman upgraded to 6 (BoltDB and iptables support dropped, `netavark` the only networking backend, `slirp4netns` replaced by `pasta` for rootless); x86_64-darwin support dropped in nixpkgs.
- 27.05 (unstable): `boot.loader.refind` and `bridge-utils` removed; `runc` removed from the podman default runtimes (`virtualisation.podman.extraRuntimes = [ pkgs.runc ]` restores).

## What happens on switch

`switch-to-configuration` runs the activation script (users, /etc symlinks, tmpfiles, bootloader entries), then diffs systemd units against the running system: changed units are restarted, new units started, removed units stopped. Per-service controls under `systemd.services.<name>`:

- `restartIfChanged` (default true): restart the unit when its unit file or any `restartTriggers` change. `restartTriggers` is a list of store paths or strings whose change forces a restart even when the unit file itself is identical.
- `reloadTriggers`: list whose change reloads the unit; if anything other than a reload trigger changes, the unit is restarted instead. Preferred over the deprecated `reloadIfChanged` (default false).
- `stopIfChanged` (default true): stop the old unit before starting the new one; false for units that must not drop.

In 26.11 a switch also applies changed units from `/etc/systemd/user` for logged-in users. Home Manager applies its own units through its activation.

## systemd services and timers

```nix
systemd.services.<name> = {
  description = "Example service";
  wantedBy = [ "multi-user.target" ];   # omit for on-demand units
  after = [ "network-online.target" ];
  wants = [ "network-online.target" ];
  serviceConfig = {
    ExecStart = "${pkgs.<pkg>}/bin/<cmd> --flag";
    Restart = "on-failure";
    DynamicUser = true;
    StateDirectory = "<name>";          # /var/lib/<name> owned by the unit
  };
};

systemd.timers.<name> = {
  wantedBy = [ "timers.target" ];
  timerConfig = {
    OnCalendar = "daily";   # or "Mon *-*-* 03:00:00", see systemd.time(7)
    Persistent = true;      # catch up missed runs after downtime
  };
};
```

- Never use `after = [ "network.target" ]` for services that need connectivity; use `network-online.target` plus `wants`.
- Prefer `DynamicUser = true` plus `StateDirectory`/`CacheDirectory` over hand-managing users for simple daemons.
- Secrets never go in `ExecStart` arguments or `environment`: they land in the store and the process list. Use `EnvironmentFile` or `LoadCredential`; see `deployment-secrets.md`.

## Users

```nix
users.users.<name> = {
  isNormalUser = true;
  extraGroups = [ "wheel" "networkmanager" ];
  openssh.authorizedKeys.keys = [ "ssh-ed25519 AAAA..." ];
  hashedPasswordFile = config.sops.secrets.<name>-password.path;  # hashed, from sops/agenix
};
```

- `users.mutableUsers` defaults to true: `passwd` and `useradd` work imperatively, and `users.users.<name>.password*` options apply only at user creation. Set `users.mutableUsers = false` for fully declarative users; then passwords must come from `hashedPassword`/`hashedPasswordFile`/`initialPassword`/`initialHashedPassword` and imperative changes are lost on activation.
- Never use plaintext `password` except for throwaway installer images. Prefer `hashedPasswordFile` pointing at a secret; a literal `hashedPassword` lands in the world-readable store, where any local user can attack it offline.
- [userborn](https://github.com/nikstur/userborn) is an alternative user/group creation implementation: `services.userborn.enable = true` (default false). The module asserts it is incompatible with `systemd.sysusers.enable`, the other experimental replacement; the default remains classic activation-script creation.
- Password for `hashedPasswordFile` content: generate with `mkpasswd` (yescrypt is the default method; `mkpasswd -m yescrypt` is explicit); sops/agenix decrypt at runtime, see `deployment-secrets.md`.

## Networking

- `networking.networkmanager.enable = true` is the desktop/laptop choice. `networking.useNetworkd = true` selects systemd-networkd, the server choice; do not enable both. On a fresh install neither is enabled: the legacy scripted `networking.interfaces` setup runs.
- Firewall: `networking.firewall.enable` defaults to true and blocks inbound. Open ports with `networking.firewall.allowedTCPPorts`/`allowedUDPPorts`, per-interface under `interfaces.<iface>`; `trustedInterfaces` bypasses filtering entirely (typical for `tailscale0`, podman bridges).
- nftables backend: `networking.nftables.enable = true` switches the firewall default backend to `nftables` (the `networking.firewall.backend` option, default `iptables`, follows it) and lets you add `networking.nftables.ruleset` verbatim rules; `extraCommands`/`extraStopCommands` are incompatible with that backend.
- Set `networking.hostName`, because `nixos-rebuild --flake .` uses it to select the configuration. NAT, bridges, WireGuard are declarative under `networking.nat`, `networking.bridges`, `networking.wireguard.interfaces`; `networking.hosts` is declarative `/etc/hosts`.

## SSH and bootloaders

```nix
services.openssh = {
  enable = true;
  settings = {
    PasswordAuthentication = false;
    KbdInteractiveAuthentication = false;
    PermitRootLogin = "no";
  };
};
```

`services.openssh.settings` writes sshd_config keys verbatim; values that are lists of strings join with spaces (e.g. `AllowUsers`).

Typical bootloader setup:

```nix
boot.loader.systemd-boot.enable = true;        # UEFI
boot.loader.efi.canTouchEfiVariables = true;
boot.loader.systemd-boot.configurationLimit = 10;
# or with GRUB:
boot.loader.grub.configurationLimit = 10;
```

- `configurationLimit` caps boot entries so `/boot` does not fill; set it on every systemd-boot machine.
- systemd stage 1 is unconditional since 26.11. Never write `boot.initrd.systemd.enable` in a 26.11 configuration: the option was removed and evaluation fails.
- Kernels: `boot.kernelPackages = pkgs.linuxPackages_latest;` for newest, `pkgs.linuxPackages` for the LTS default (kernel 6.18 in 26.11), `pkgs.linuxPackages_6_18` style for pinning.
- Hardware: `hardware-configuration.nix` is generated by `nixos-generate-config` at install time and holds `fileSystems`, `boot.initrd.availableKernelModules`, CPU microcode. [nixos-hardware](https://github.com/NixOS/nixos-hardware) provides per-device modules covering firmware quirks, GPU and power tuning; use it instead of copying workarounds by hand. The newer alternative is [nixos-facter](https://github.com/nix-community/nixos-facter): its modules are upstreamed in nixpkgs under `hardware.facter` and auto-configure boot modules, firmware, graphics, networking and more from a JSON report, e.g. `hardware.facter.reportPath = ./facter.json`.

## Nix daemon settings and auto upgrade

```nix
nix.settings = {
  experimental-features = [ "nix-command" "flakes" ];
  auto-optimise-store = true;
};
nix.gc = {
  automatic = true;
  dates = "weekly";
  options = "--delete-older-than 30d";
};

system.autoUpgrade = {
  enable = true;
  flake = "github:<owner>/<repo>#<hostname>";
  dates = "04:00";
  allowReboot = false;         # true reboots automatically when needed
};
```

- `nix.gc` never deletes the current generation's closure, but it deletes rollback generations; keep `boot.loader.*.configurationLimit` aligned with GC retention. `system.autoUpgrade` with a flake evaluates the flake at upgrade time; commit lock updates in CI if the lock must stay controlled.

## Containers

Declarative NixOS containers (share host kernel, nix store):

```nix
containers.<name> = {
  autoStart = true;
  privateNetwork = true;
  hostAddress = "192.168.100.10";
  localAddress = "192.168.100.11";
  config = {
    services.nginx.enable = true;
    system.stateVersion = "26.11";
  };
};
```

OCI containers (docker/podman) via `virtualisation.oci-containers`:

```nix
virtualisation.oci-containers = {
  backend = "podman";   # or "docker"
  containers.<name> = {
    image = "docker.io/library/nginx:latest";
    ports = [ "127.0.0.1:8080:80" ];
    volumes = [ "/var/lib/<name>/data:/data" ];
    environmentFiles = [ config.sops.secrets.<name>-env.path ];
    autoStart = true;   # default
  };
};
```

`image` by tag pulls imperatively at runtime; for reproducibility pin a digest or use `imageFile` (a `dockerTools.buildImage` derivation) or `imageStream` (the two are mutually exclusive, asserted). Details in `cross-images.md`.

## Foreign binaries

Prebuilt binaries patched for FHS expectations:

- `programs.nix-ld.enable = true` installs a shim dynamic linker at the standard `/lib64/ld-linux-x86-64.so.2` path so unpatched binaries start; extend libraries with `programs.nix-ld.libraries` ([module](https://github.com/NixOS/nixpkgs/blob/master/nixos/modules/programs/nix-ld.nix)).
- `services.envfs.enable = true` provides `/bin`/`/usr/bin` lookups via a fuse filesystem so `#!/usr/bin/env` scripts work. nix-ld handles dynamic linking only; binaries that shell out to `/usr/bin` paths still need envfs or patching.
- `steam-run` (`nix run nixpkgs#steam-run`) is an FHS chroot for stubborn binaries and games; `buildFHSEnv` is the packaging-level equivalent.

## Impermanence

Erase-your-darlings pattern: root on tmpfs or a wiped btrfs subvolume, state survives only in a persistent subtree at `/persist`. Two community modules implement it (neither is a NixOS feature): [impermanence](https://github.com/nix-community/impermanence) provides `environment.persistence."/persist"` with `directories`/`files` bind-mount lists, implemented with bash activation scripts (import `impermanence.nixosModules.impermanence`); [preservation](https://github.com/nix-community/preservation) is the newer interpreter-free alternative using systemd mounts and tmpfiles rules (`preservation.enable` plus `preservation.preserveAt."/state"`), required on interpreter-less/perlless systems where impermanence's bash scripts cannot run, and NOT a drop-in replacement.

Anything not declared is lost on reboot. Secrets keys must live in persisted storage, and users with `mutableUsers = false` need passwords declared or they are locked out after reboot.

## Secure boot

NixOS secure boot uses [lanzaboote](https://github.com/nix-community/lanzaboote), which signs unified kernel images; it replaces systemd-boot, so set `boot.loader.systemd-boot.enable = lib.mkForce false`. Setup flow ([upstream guide](https://github.com/nix-community/lanzaboote/blob/master/docs/getting-started/prepare-your-system.md)):

```console
$ sudo sbctl create-keys   # keys land in /var/lib/sbctl
```

```nix
{
  imports = [ inputs.lanzaboote.nixosModules.lanzaboote ];
  boot.loader.systemd-boot.enable = lib.mkForce false;
  boot.lanzaboote.enable = true;
  boot.lanzaboote.pkiBundle = "/var/lib/sbctl";
}
```

Rebuild, run `sudo sbctl verify`, enter firmware Setup Mode, then `sudo sbctl enroll-keys --ignore-immutable --microsoft`; confirm with `bootctl status` showing `Secure Boot: enabled (user)`. Notable options: `configurationLimit` (defaults to systemd-boot's), `autoGenerateKeys.enable`, `autoEnrollKeys.enable` with `includeMicrosoftKeys` (default true), `measuredBoot` and `bootCounting`. Pin the input to a release tag, e.g. `github:nix-community/lanzaboote/v1.2.0` with `inputs.nixpkgs.follows = "nixpkgs"`.

## perlless and recovery

`profiles/perlless` (imported from `<nixpkgs/nixos/modules/profiles/perlless.nix>`) removes perl from the system closure: enables `system.etc.overlay.enable` and `services.userborn.enable` (both at mkDefault priority), drops nixos-generate-config, GRUB, documentation, and fails evaluation if any store path contains "perl" via `system.forbiddenDependenciesRegexes`. Strict opt-in, not a default.

Recovery procedures:

- Boot failure: pick an older generation from the boot menu. From a rescue ISO: mount the root filesystem at `/mnt` (plus `/mnt/boot` when separate), `nixos-enter` into it, then `nixos-rebuild boot --rollback` or run `/nix/var/nix/profiles/system-<N>-link/bin/switch-to-configuration boot` inside the chroot.
- Full `/boot` (common on systemd-boot with many generations): garbage collection alone does not free `/boot`. The bootloader installer removes old kernels and entries when it runs. First set a lower `configurationLimit` and run `nixos-rebuild boot`. If generations must go, delete only the oldest with `nix-env -p /nix/var/nix/profiles/system --delete-generations +5`, then run `/nix/var/nix/profiles/system/bin/switch-to-configuration boot`. DESTRUCTIVE: deleted generations cannot be used for rollback. Do not delete files from `/boot` by hand unless the installer has no space to run, and rerun it afterwards.
- Activation failure mid-switch: the system mostly stays on the previous generation's services; inspect `journalctl -u nixos-activation` and `systemctl --failed`, fix the config, rerun.
- Rollback when networking/users are broken but boot works: `sudo nixos-rebuild switch --rollback` is instant because both closures are already in the store.
