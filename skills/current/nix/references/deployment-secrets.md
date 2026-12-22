# Remote Deployment, Disk Layouts, and Secrets Management

Read when deploying NixOS to remote machines, installing bare-metal servers with nixos-anywhere/disko, or wiring secrets with sops-nix or agenix. Assumes flakes. NixOS 26.11 is current stable.

## Contents

- Remote deployment options
- nixos-anywhere
- disko
- Lockout prevention
- The secrets rule
- sops-nix
- agenix
- systemd credentials
- Bootstrap order for new hosts
- Secrets in home-manager and flakes

## Remote deployment options

| Tool | Model | When to use |
|---|---|---|
| `nixos-rebuild switch --target-host` | push, built-in, one host | single machine already running NixOS; see `nixos.md` |
| [deploy-rs](https://github.com/serokell/deploy-rs) | push, flake `deploy.nodes` output, magic rollback | fleets needing automatic rollback, non-system profiles, or unprivileged per-user deploys |
| [colmena](https://github.com/zhaofengli/colmena) | push, parallel, per-node tags, `colmena apply` | simple fleets sharing one hive with SSH root access |
| [nixos-anywhere](https://github.com/nix-community/nixos-anywhere) | push, kexec bootstrap + disko + install | bare metal, VPS, VMs with no NixOS yet |
| [comin](https://github.com/nlewo/comin) | pull, host polls a git repo and rebuilds itself | hosts behind NAT/firewall that cannot accept inbound SSH |
| clan | full fleet framework (inventory, vars, secrets) | covered by the clan skill, not this file |

`nixos-rebuild` deploy example: `nixos-rebuild switch --flake .#<host> --target-host root@<ip> --build-host localhost`. Use `--use-substitutes` when the target downloads faster from the binary cache than from your build host. Set `NIX_SSHOPTS` for extra SSH flags.

deploy-rs: define `deploy.nodes.<name>.hostname` and `deploy.nodes.<name>.profiles.system = { user = "root"; path = deploy-rs.lib.x86_64-linux.activate.nixos self.nixosConfigurations.<name>; };` then `deploy .#<name>` ([README](https://github.com/serokell/deploy-rs)). Settings are camelCase at deploy/node/profile level with profile overriding node overriding deploy: `magicRollback` (default true, rolls back when the node fails to confirm after activation), `autoRollback` (default true), `confirmTimeout` (default 30 seconds), `activationTimeout` (default 240), `remoteBuild` (default false), `fastConnection`, `interactiveSudo`, `sshOpts`, `sshUser`. Validate the flake schema with `checks = builtins.mapAttrs (system: deployLib: deployLib.deployChecks self.deploy) deploy-rs.lib;`.

colmena: the flake output MUST be named `colmenaHive`, built with `colmena.lib.makeHive` (or `pkgs.colmena.makeHive`); `meta.nixpkgs` is required inside the hive. The hive schema is pinned (`v0.5`): the CLI errors when it differs, so the colmena CLI version and the flake input version must match. Per-node `deployment.` options: `targetHost` (default the node name; null means local-only), `targetUser` (default `"root"`), `targetPort`, `tags` (filter with `colmena apply --on @tag`, globs allowed), `buildOnTarget` (default false), `allowLocalDeployment` (required for `colmena apply-local` with matching `networking.hostName`), and `keys` for out-of-band secret upload at `/run/keys` (never entering the store, default mode `0600`, `uploadAt` default `pre-activation`). `colmena apply` goals: `switch` (default), `boot`, `test`, `build`, `push`. colmena has no magic-rollback equivalent; that is the deploy-rs differentiator.

comin: `services.comin = { enable = true; remotes = [{ name = "origin"; url = "https://github.com/<owner>/<repo>"; branches.main.name = "main"; }]; };`. The host evaluates `nixosConfigurations."<hostname>"` from the polled repo, so `networking.hostName` or `services.comin.hostname` MUST be set (asserted). `repositoryType` defaults to `"flake"`; with `"nix"` you MUST set `systemAttr`. `repositorySubdir` (default `"."`) selects a subdirectory. comin also ships a nix-darwin module evaluating `darwinConfigurations."<hostname>"`.

## nixos-anywhere

[nixos-anywhere](https://github.com/nix-community/nixos-anywhere) installs NixOS onto any machine reachable by SSH: it kexecs a NixOS installer into RAM on the target, partitions disks with disko, copies the closure, installs, reboots.

```console
$ nix run github:nix-community/nixos-anywhere -- \
    --flake .#<host> \
    --generate-hardware-config nixos-generate-config ./hardware-configuration.nix \
    --target-host root@<ip>
```

DESTRUCTIVE: nixos-anywhere reformats the target's disks according to your disko config. The `disko` phase first unmounts and DESTROYS all filesystems on the disks the config touches, then creates and mounts new ones. There is no confirmation beyond running the command. Never point it at a machine with data you want to keep.

Key flags ([CLI reference](https://github.com/nix-community/nixos-anywhere/blob/main/docs/cli.md), from `src/nixos-anywhere.sh`):

- `--vm-test`: build everything and test the disk configuration in a local VM WITHOUT touching the target. Always do this before first installing a new disko layout.
- `--generate-hardware-config nixos-facter|nixos-generate-config <path>`: probe the target's hardware and write the file locally before installing; commit it and reference it from the host config. nixos-facter's NixOS modules are upstreamed in nixpkgs as `hardware.facter` (`hardware.facter.reportPath = ./facter.json`), which auto-configures much more than `hardware-configuration.nix` (boot modules, firmware, graphics, networking, bluetooth).
- `--extra-files <path>`: recursively copy a local directory tree to `/` of the new system (existing files overwritten, owned by root unless fixed); use for pre-seeding SSH host keys or secret keys. `--chown <path> <uid:gid>` fixes ownership afterwards, repeatable. `--copy-host-keys` copies `/etc/ssh/ssh_host_*` from the target's existing OS.
- `--disk-encryption-keys <remote-path> <local-path>`: copy a file or pipe into the installer environment after kexec but before installation, for LUKS keys (repeatable; not copied to the installed system).
- `--phases kexec,disko,install,reboot`: run a subset, e.g. `--phases install` after fixing a failure; the comma list is the default order.
- `--disko-mode disko|mount|format`: `disko` (default) destroys and recreates; `format` only creates filesystems on already-partitioned disks; `mount` only mounts the existing layout.
- `--build-on auto|remote|local` (default auto): where to build the closure; `auto` builds locally when possible and falls back to remote. `--build-on-remote` is the older boolean form.
- `--kexec <tarball>`: use a custom kexec image, e.g. for aarch64 or low-RAM machines; `--no-disko-deps` uploads only the disko script without the partitioning tool closure for low-RAM targets.
- `-i <identity-file>`, `-p`/`--ssh-port`, `--ssh-option` (repeatable), `--post-kexec-ssh-port` (default 22), `--env-password` with `$SSHPASS` for password-only targets, `-s`/`--store-paths <disko-script> <nixos-system>` to skip the flake build entirely, `--from <store-uri>` to copy closures from another store.

## disko

[disko](https://github.com/nix-community/disko) declares disk partitioning in Nix; nixos-anywhere and `disko-install` consume it. Minimal GPT+ESP+ext4 layout ([examples](https://github.com/nix-community/disko/tree/master/example)):

```nix
{
  disko.devices.disk.main = {
    device = "/dev/disk/by-id/<disk-id>";   # stable by-id path, never /dev/sda on real hardware
    type = "disk";
    content = {
      type = "gpt";
      partitions = {
        ESP = {
          type = "EF00";
          size = "500M";
          content = {
            type = "filesystem";
            format = "vfat";
            mountpoint = "/boot";
            mountOptions = [ "umask=0077" ];
          };
        };
        root = {
          size = "100%";
          content = {
            type = "filesystem";
            format = "ext4";
            mountpoint = "/";
          };
        };
      };
    };
  };
}
```

btrfs with subvolumes: partition content is `type = "btrfs"` with `subvolumes."/root".mountpoint = "/"`, `subvolumes."/nix"`, `subvolumes."/persist"`. LUKS: partition content is `type = "luks"` with `name = "crypted"`, `settings.allowDiscards = true`, optional `settings.keyFile`, and nested `content` (a filesystem, or `type = "lvm_pv"` paired with a separate `disko.devices.lvm_vg` entry). See `luks-lvm.nix` and `btrfs-subvolumes.nix` in the disko examples.

Modes and what they destroy ([reference](https://github.com/nix-community/disko/blob/master/docs/reference.md)):

| Mode | Effect |
|---|---|
| `destroy,format,mount` (the default, alias `disko`) | DESTRUCTIVE: unmounts filesystems and destroys partition tables of the selected disks, then formats and mounts |
| `format` | creates partition tables, zpools, lvms, raids and filesystems only where they do not exist yet |
| `mount` | mounts only; destroys nothing |
| `format,mount` | format then mount |
| `destroy` | DESTRUCTIVE: unmounts and destroys partition tables of the selected disks only |

Generated scripts come from `system.build`: `nix build .#nixosConfigurations.<host>.config.system.build.diskoScript` (the `.disko` and `.diskoNoDeps` outputs are deprecated aliases that print warnings; use `diskoScript`/`diskoScriptNoDeps`). Inspect the script before trusting a layout. `disko.enableConfig` (default true) makes disko emit `fileSystems`/`boot`/`swapDevices` config; set it false on installer images, otherwise the installer recursively reconfigures its own mounts.

## Lockout prevention

Remote deploys can brick access. Rules:

1. Always keep a running SSH session open to the host while deploying; test a second new session before closing it.
2. Use `nixos-rebuild test` (or `colmena apply test`) before committing with `switch`/`boot`. `test` activates without touching the boot default, so a reboot recovers.
3. deploy-rs magic rollback is enabled by default: it activates, reconnects to confirm, and rolls back automatically if confirmation fails within `confirmTimeout` seconds. Keep it on rather than building your own watchdog.
4. Never change `services.openssh` settings, firewall rules, and user keys in the same deploy as unrelated risky changes; deploy connectivity changes alone first.
5. Keep `users.users.root.openssh.authorizedKeys.keys` or a wheel user with a working key as a fallback path independent of any service account.
6. On hosts with console access uncertainty, prefer `boot` over `switch` for kernel/bootloader changes, then reboot deliberately and confirm before the next change.

## The secrets rule

Anything in the Nix store is world-readable by every local user (`/nix/store` is `r-x` for all). Consequences:

- NEVER write secrets as string literals in any `.nix` file: they are copied into the store verbatim inside the system closure.
- NEVER use `builtins.readFile ./secret` or interpolate a secret into a config string with `${}`: the result lands in a store derivation, world-readable, permanently even after deletion of the source.
- NEVER pass secrets via `environment`, `serviceConfig.ExecStart` arguments, or module options of type `str` unless the option documentation says it is a file path.
- Correct channel: the config references a runtime PATH (e.g. `/run/secrets/<name>`); a secrets tool decrypts at activation time into tmpfs/ramfs outside the store. Services read the path at runtime through `EnvironmentFile`, `LoadCredential`, or their own file path option (`passwordFile`, `environmentFile`, `credentialsFile` etc.).
- `sops.secrets.<name>.path` and `age.secrets.<name>.path` evaluate to that runtime path string, so referencing them in configuration is safe: only the path enters the store, never the content.

## sops-nix

[sops-nix](https://github.com/Mic92/sops-nix) decrypts secrets stored in-repo (sops YAML/JSON/binary, encrypted to age or GPG recipients) at activation time into `/run/secrets` (tmpfs).

Setup:

1. Convert the host SSH key to an age recipient with `ssh-to-age` (ed25519 keys only): `ssh-to-age < /etc/ssh/ssh_host_ed25519_key.pub`. For your own admin key: `ssh-to-age -private-key -i ~/.ssh/id_ed25519 > ~/.config/sops/age/keys.txt`.
2. Write `.sops.yaml` at the repo root listing recipients and `creation_rules` with `path_regex`.
3. Edit secrets with `sops secrets/<host>.yaml`; sops encrypts in place.
4. In the host config:

```nix
{
  imports = [ inputs.sops-nix.nixosModules.sops ];

  sops.defaultSopsFile = ./secrets/<host>.yaml;

  sops.secrets.<name> = {
    owner = "nginx";            # unset means no ownership enforcement
    group = "nginx";
    mode = "0400";              # the default
    restartUnits = [ "nginx.service" ];  # restart when the secret changes
    # reloadUnits exists for reload-capable units
  };
  sops.secrets.<name2>.neededForUsers = true;

  users.users.<user> = {
    isNormalUser = true;
    hashedPasswordFile = config.sops.secrets.<name2>.path;
  };

  systemd.services.<svc>.serviceConfig.EnvironmentFile =
    config.sops.secrets.<svc>-env.path;
}
```

- `config.sops.secrets.<name>.path` is the runtime path to reference elsewhere; by default `/run/secrets/<name>`.
- `sops.age.sshKeyPaths` is auto-populated (mkDefault) from `config.services.openssh.hostKeys` filtered to ed25519 keys when openssh is enabled, so on servers you do NOT need to set it; same for `sops.gnupg.sshKeyPaths` with rsa keys. On hosts without openssh it is empty and you MUST set `sops.age.keyFile` (e.g. `"/var/lib/sops-nix/key.txt"`) or `sops.age.sshKeyPaths` explicitly; `sops.age.keyFile` is also the choice for a dedicated non-SSH age key.
- Secret defaults: `mode` `"0400"`, `owner` null (no enforcement), `restartUnits`/`reloadUnits` empty. `sops.validateSopsFiles` defaults to true, which copies the encrypted sops files into the store at evaluation time for validation; set it false to keep them out.
- `neededForUsers = true` decrypts a secret earlier (before users are created) into `/run/secrets-for-users` because sops-nix normally runs after user creation, so `hashedPasswordFile` cannot otherwise point at a sops secret. Such secrets cannot have an owner set (users do not exist yet). Store the password hashed (`mkpasswd`). On sysusers systems this additionally requires `users.mutableUsers` (the module asserts).
- `sops.useSystemdActivation` auto-enables when `systemd.sysusers.enable` or `services.userborn.enable` is set: secrets then install via `sops-install-secrets.service` ordered before `sysinit.target` instead of activation scripts. Relevant on perlless/sysusers systems.
- Templates render files mixing secret values and plaintext config:

```nix
sops.templates."<app>.toml" = {
  content = ''
    password = "${config.sops.placeholder."<app>/password"}"
    listen = "0.0.0.0:8080"
  '';
  owner = "<app>";
};
```

Each secret must be declared in `sops.secrets` for the placeholder to resolve. The rendered file is a runtime file owned as configured, never a store path.

- RSA SSH host keys cannot be converted to age; use ed25519 host keys or a dedicated `age.keyFile`.

## agenix

[agenix](https://github.com/ryantm/agenix) is the alternative: secrets are `.age` files encrypted with the `age` CLI, recipients listed in a `secrets.nix` Nix file mapping file names to public keys.

```nix
# secrets.nix (not a secret itself, only public keys)
let
  host1 = "ssh-ed25519 AAAA... host1";
  admin = "ssh-ed25519 AAAA... admin";
in {
  "example.age".publicKeys = [ host1 admin ];
}
```

Encrypt with `agenix -e example.age`. System config:

```nix
{
  imports = [ inputs.agenix.nixosModules.default ];

  age.secrets.example.file = ./secrets/example.age;
  # reference config.age.secrets.example.path wherever a secret file is expected
}
```

- `age.identityPaths` default is NOT a static path: on NixOS it derives from `config.services.openssh.hostKeys` filtered to rsa and ed25519 keys when openssh is enabled (both types work as identities in age itself), empty otherwise, and the module asserts it must be non-empty. Set it explicitly on servers without openssh.
- Decryption happens at activation into a ramfs generation directory under `/run/agenix.d` symlinked at `/run/agenix` (`age.secretsDir`). Per-secret options: `path` (custom location), `mode` (default `"0400"`), `owner` (default `"0"`), `group`, `symlink` (default true). The old `age.sshKeyPaths` name is renamed to `identityPaths`.
- agenix has no `restartUnits` equivalent, no templates, and no `neededForUsers` mechanism; services do not auto-restart when a secret rotates. sops-nix is the more feature-complete choice for most setups; agenix is simpler and fine for rarely rotated service secrets. `age.ageBin` is overridable, e.g. to `rage`.

age 1.4 note: nixpkgs updated `age` to 1.4.0 in 26.11, where `age-keygen` generates post-quantum hybrid keys by default and `age` warns on use of legacy non-PQ keys ([nixpkgs 26.11 release notes](https://nixos.org/manual/nixpkgs/stable/release-notes.html)). Explicit PQ keys are generated with `age-keygen -pq`; public PQ keys start with `age1pq1`, private keys with `AGE-SECRET-KEY-PQ-1`. A secret encrypted to both a classical and a PQ recipient is NOT post-quantum safe, since breaking the classical recipient suffices ([sops-nix README](https://github.com/Mic92/sops-nix)). SSH host keys used by either tool are classical. Keys generated by older age versions keep decrypting with 1.4, but older age cannot decrypt PQ keys, so every decrypting machine must run age 1.4+ before you adopt PQ recipients.

## systemd credentials

Services that support it can avoid on-disk secrets entirely:

```nix
systemd.services.<svc> = {
  serviceConfig = {
    LoadCredential = "dbpassword:${config.sops.secrets.dbpassword.path}";
    # or encrypted-at-rest form: LoadCredentialEncrypted
  };
};
```

The credential lands in `$CREDENTIALS_DIRECTORY/dbpassword` inside the service's mount namespace, invisible to other processes. `LoadCredentialEncrypted` decrypts credentials that were encrypted with `systemd-creds` against the host's TPM2 or `/var/lib/systemd/credential.secret`; the plain form is what you pair with sops-nix/agenix since the file is already access-controlled. This composes with, does not replace, the secrets tools.

## Bootstrap order for new hosts

Order matters because secret decryption keys must exist before first boot:

1. Generate or collect the target's SSH host keys before install when possible. Either pre-generate (`ssh-keygen -t ed25519`) and pass them with nixos-anywhere `--extra-files`, or let the first boot generate them and re-encrypt secrets afterwards.
2. Add the host age recipient to `.sops.yaml` / `secrets.nix` and re-encrypt (`sops updatekeys` or re-run `agenix -e`) so the new host can decrypt its secrets.
3. Install with nixos-anywhere including `--extra-files` for the keys (`/etc/ssh` tree) and `--copy-host-keys` when reusing existing ones.
4. First boot decrypts via `sops.age.sshKeyPaths` or agenix `identityPaths` pointing at those host keys.
5. With impermanence, the key material MUST be inside the persisted tree or bootstrapped by an external process each boot.

## Secrets in home-manager and flakes

- sops-nix ships a home-manager module (`inputs.sops-nix.homeManagerModules.sops`); it decrypts with a user systemd service `sops-nix.service` into `$XDG_RUNTIME_DIR/secrets.d` rather than `/run/secrets`, requires systemd user sessions rather than activation scripts, and offers a subset of features (no ramfs ownership tricks).
- agenix also ships a home-manager module (`inputs.agenix.homeManagerModules.default`) with the same `age.secrets` interface at user level.
- Flakes and private inputs: a flake input URL like `git+ssh://git@github.com/<org>/<private-repo>` uses the SSH agent at evaluation time; for HTTPS private repos configure `access-tokens` in `nix.conf` (`access-tokens = github.com=<token>` via `nix.settings` or `--option`) or a `netrc-file`. NEVER hardcode tokens in `flake.nix` URLs: they land in the lock file and the store. CI needs the token passed through its own secret store, and the fetched private input's closure is still world-readable in the local store, so private inputs are for proprietary-but-not-secret code, not for secret values.
- Never put secrets in flake inputs at all; secrets belong in the sops/agenix encrypted files of the repo, or in an external secrets manager (the `services.openbao-agent` module exists since 26.11).
