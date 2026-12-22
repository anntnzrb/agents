# Home Manager and nix-darwin

Read this when installing or configuring Home Manager or nix-darwin, migrating their options after an upgrade, or sharing one flake across NixOS, macOS, and standalone Linux.

## Contents

- Home Manager install modes and branches
- Core Home Manager options (files, activation, sessions, collisions, generations)
- Release notes and stateVersion-dependent defaults
- Writing and testing Home Manager modules
- Non-NixOS Linux
- nix-darwin setup and options
- Shared-config pattern

## Home Manager install modes

Decision table:

| Situation | Mode |
|---|---|
| NixOS system you control | NixOS module (`home-manager.users`) |
| macOS with nix-darwin | nix-darwin module (`home-manager.users`) |
| Any other Linux or macOS user account | Standalone `home-manager` CLI |
| Multiple users on one machine without root | Standalone per user |

Match the Home Manager input branch to the nixpkgs branch: `release-26.11` for nixpkgs `nixos-26.11`/`nixpkgs-26.11`, `master` for nixpkgs unstable. Verified upstream branches include `release-25.05`, `release-25.11`, `release-26.05`, `release-26.11`; there is no branch for 27.05 yet. Mismatched branches (e.g. HM master against 26.11 nixpkgs) break because modules reference renamed nixpkgs packages.

Standalone flake ([manual](https://nix-community.github.io/home-manager/index.xhtml#sec-flakes-standalone)):

```nix
{
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.11";
  inputs.home-manager = {
    url = "github:nix-community/home-manager/release-26.11";
    inputs.nixpkgs.follows = "nixpkgs";
  };
  outputs = { nixpkgs, home-manager, ... }: {
    homeConfigurations."<user>" = home-manager.lib.homeManagerConfiguration {
      pkgs = nixpkgs.legacyPackages.x86_64-linux;
      modules = [ {
        home.username = "<user>";
        home.homeDirectory = "/home/<user>";
        home.stateVersion = "26.11";
        programs.git.enable = true;
      } ];
    };
  };
}
```

Activate with `home-manager switch --flake <path>#<user>`; bootstrap the CLI with `nix run home-manager/release-26.11 -- init --switch --flake <path>` for first-time setup, or `nix run home-manager/release-26.11 -- switch --flake <path>#<user>` once the configuration exists. On Darwin use `aarch64-darwin` and `/Users/<user>`.

NixOS module flake ([manual](https://nix-community.github.io/home-manager/index.xhtml#sec-flakes-nixos-module)):

```nix
{
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.11";
  inputs.home-manager = {
    url = "github:nix-community/home-manager/release-26.11";
    inputs.nixpkgs.follows = "nixpkgs";
  };
  outputs = { nixpkgs, home-manager, ... }: {
    nixosConfigurations.<host> = nixpkgs.lib.nixosSystem {
      system = "x86_64-linux";
      modules = [
        home-manager.nixosModules.home-manager
        { users.users.<user>.isNormalUser = true;
          home-manager.users.<user> = {
            home.stateVersion = "26.11";
            programs.git.enable = true;
          };
        }
      ];
    };
  };
}
```

nix-darwin module is identical in shape but uses `home-manager.darwinModules.home-manager` inside `nix-darwin.lib.darwinSystem`.

Key module options in the NixOS/nix-darwin integration ([source](https://github.com/nix-community/home-manager/blob/master/nixos/common.nix)):

- `home-manager.useGlobalPkgs`: reuse the system nixpkgs instance for users, disabling per-user `nixpkgs.*` options. Faster evaluation, consistent overlays; turn off only if users need a different nixpkgs.
- `home-manager.useUserPackages`: install user packages through `users.users.<name>.packages` into `/etc/profiles/per-user/<user>` instead of the user's profile, so `nixos-rebuild` alone manages them. Required for fully declarative user environments.
- `home-manager.extraSpecialArgs`: extra module arguments for all users (like `specialArgs`); per-user via `home-manager.users.<name>` module args. The system configuration is already passed to user modules as the `osConfig` argument.
- `home-manager.sharedModules`: modules added to every user configuration.
- `home-manager.verbose` sets `VERBOSE=1` in the activation service.
- `home-manager.enableLegacyProfileManagement` (default false) keeps a per-user `home-manager` Nix profile like standalone installs; leave it off unless something depends on that profile.
- `home-manager.minimal` imports only the modules HM needs to function, disabling almost every module; only for vendoring a custom module set.
- The module auto-fills `home.username`, `home.homeDirectory`, and `home.uid` from `users.users.<name>` and forwards the system `nix.enable`/`nix.package`; do not set these per user. The user must exist in `users.users` (on nix-darwin declaring just `users.users.<user>.home = "/Users/<user>";` is enough) or evaluation fails with `attribute '<user>' missing`.
- `home-manager.backupFileExtension` / `backupCommand` / `overwriteBackup`: see collisions below.
- `home-manager.startAsUserService` (26.05+): run activation as a user systemd service at login rather than a system service at boot, needed when home directories mount late (pam_mount).

## Core Home Manager options

- `home.stateVersion` is a string like `"26.11"`. Pin it at first install and never bump blindly: it gates changed defaults (see below). It is a HM release version, not tied to `system.stateVersion`.
- `home.file."<path>"` writes files relative to `$HOME`; `xdg.configFile."<path>"` and `xdg.dataFile` write under XDG dirs. Attributes: `source`, `text`, `target`, `executable`, `recursive`, `force` (unconditionally replaces the target even if it is a real file, silently deleting it; never combine blindly with directories you care about), `onChange` shell hook.
- `config.lib.file.mkOutOfStoreSymlink <path>` makes the generated symlink point to a path outside the store, so edits to the original file (e.g. a live dotfiles checkout) apply without rebuilding. A relative `./` path resolves to an absolute path relative to the configuration file at evaluation time; within flakes use `"/home/<user>/dotfiles/nvim"` or another absolute path because flake sources are copied to the store first.
- Prefer `programs.<name>.enable` plus `programs.<name>.settings` over raw `home.file` whenever the module exists: modules type-check settings, wire services, and handle migrations. Use `home.packages` only for programs that need no configuration or have no module.
- `home.sessionVariables` only takes effect if Home Manager manages the shell (`programs.bash/zsh/fish.enable = true`) or you manually source `~/.nix-profile/etc/profile.d/hm-session-vars.sh` (fish: `hm-session-vars.fish`). This is the most common reason session variables "do nothing" ([FAQ](https://nix-community.github.io/home-manager/index.xhtml#_why_are_the_session_variables_not_set)). Changes also require a fresh login or shell. Use `home.sessionVariablesExtra` for unquoted shell expansions. `home.sessionPath` prepends entries to PATH in the same file. When HM runs as a NixOS/nix-darwin module the file lives at `/etc/profiles/per-user/<user>/etc/profile.d/hm-session-vars.sh`.

### Activation DAG

`home.activation` is a `lib.hm.types.dagOf str` ([manual](https://nix-community.github.io/home-manager/index.xhtml#sec-option-types-dag)). Entries before `writeBoundary` must only inspect state and abort on anomalies; anything with side effects MUST be ordered after it:

```nix
{ lib, ... }: {
  home.activation.reportChanges = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
    run nix store diff-closures $oldGenPath $newGenPath || true
  '';
}
```

Inside activation blocks use the shell function `run` (in dry-run mode it prints the command instead of executing; `run --quiet` and `run --silence` suppress stdout or both streams on live runs and are mutually exclusive), `verboseEcho`, `errorEcho`, `warnEcho`, `noteEcho`, the gettext helpers `_i`/`_ip`/`_iError`/`_iWarn`/`_iNote`/`_iVerbose`, and `$VERBOSE_ARG`. Do not use `DRY_RUN_CMD` and `DRY_RUN_NULL`: both exist but are deprecated. Blocks must be idempotent.

### Services

- Linux: `systemd.user.services.<name>`, `timers`, and `sockets` take the raw unit sections `Unit`, `Service`, `Timer`, and `Install`. The NixOS names `serviceConfig`, `wantedBy`, and `script` do not exist here. Services wanting the graphical session use `Unit.PartOf = [ "graphical-session.target" ]` and `Install.WantedBy`. `systemd.user.startServices` defaults to `true`, which uses sd-switch to start and stop only the units that changed; `"sd-switch"` is the same as `true`. `"suggest"` (or `false`) only prints suggested `systemctl` commands without applying them. There is no `"legacy"` value. 26.05 added `systemd.user.packages` to install units shipped inside packages.
- Darwin: `launchd.agents.<name>` generates user agents in `~/Library/LaunchAgents`. Per-agent `enable`, `config` attribute set serialized to the plist. 26.11 added `launchd.agents.<name>.domain` (`gui` default, `user` for agents that must run without a graphical login session). Since 26.05 agents wait for `/nix/store` before starting; on macOS 26 and later they are replaced with `launchctl bootout --wait`.

### Collisions

HM aborts activation if a non-managed file blocks a managed path: `Existing file '...' is in the way` ([manual](https://nix-community.github.io/home-manager/index.xhtml#sec-usage-dotfiles)). Resolution ladder:

1. Move the settings into HM configuration and delete the unmanaged file.
2. Standalone CLI: `home-manager switch -b backup` renames blockers to `<file>.backup`; `-B trash-put` runs a custom command on each colliding file, with the colliding path as its argument, and takes precedence over `-b`.
3. Non-CLI activations (`homeManagerConfiguration` plus direct `activate`, deploy-rs): set `home.backupFileExtension`, `home.backupCommand`, `home.overwriteBackup` in the configuration. Inside the NixOS or nix-darwin system module the same settings are `home-manager.backupFileExtension`, `home-manager.backupCommand`, `home-manager.overwriteBackup`; the `home-manager.*` forms apply to all users and are system options, while the `home.*` forms live inside the user configuration.
4. `home.overwriteBackup = true` deletes an existing backup before moving the blocker; without it the `mv` fails when the backup path already exists.

Distinct from file collisions: package profile collisions (`collision between .../bin/...`) mean two packages in `home.packages` install the same binary; resolve with `lib.hiPrio`/`lib.lowPrio` or a filtered package.

### Generations and rollback

`home-manager generations` lists generations; `home-manager switch --rollback` reactivates the previous one ([manual](https://nix-community.github.io/home-manager/index.xhtml#sec-usage-rollbacks)). Generation symlinks live in `~/.local/state/home-manager/gcroots`; activate any generation directly with `<gen-path>/activate`. `home-manager expire-generations "-7 days"` (or the `services.home-manager.autoUpgrade` and generation-expiry modules) cleans old ones.

### News

`home-manager news` shows release-relevant entries gated by state version. `news.display` (default `"notify"`, alternatives `"silent"` and `"show"`) controls activation-time display; unread news blocks neither activation nor CI.

## Release highlights and stateVersion gates

From `docs/release-notes` in the home-manager repo. Entries marked `[sv]` apply only when `home.stateVersion` is at or above the named release.

26.05 ([rl-2605](https://github.com/nix-community/home-manager/blob/master/docs/release-notes/rl-2605.md)):

- RFC 42 migration sweeping the tree: `programs.ssh.settings` replaces `matchBlocks` (auto-migrated, legacy deprecated); many `extraConfig` freeform escape hatches removed in favor of typed `settings` (aerospace, aria2); `programs.mise.settings` moved to `programs.mise.globalConfig.settings`; `programs.eww` now uses `yuckConfig`/`scssConfig`.
- `programs.firefox.extensions` list removed; extensions are per-profile: `programs.firefox.profiles.<name>.extensions.packages` and `.settings`.
- `programs.vscode.pname` removed; forks get own modules: `programs.vscodium`, `programs.cursor`, `programs.windsurf`, `programs.antigravity`. `programs.neovim.extraLuaConfig` renamed to `programs.neovim.initLua`; init.lua now written to `$XDG_CONFIG_HOME/nvim/init.lua` unless `sideloadInitLua`.
- `services.ssh-agent.enable*Integration` removed; new `sshAuthSock` module manages `SSH_AUTH_SOCK` for all agent providers.
- `services.syncthing.passwordFile` removed in favor of `services.syncthing.guiCredentials`; `services.swww` renamed to `services.awww`.
- AI assistant modules (`claude-code`, `codex`, `opencode`) share a unified `context` option replacing per-module memory/instructions/rules options.
- New `home.services` namespace lifts nixpkgs modular services to user units.
- `[sv]` `programs.zsh.dotDir` defaults to `~/.config/zsh` when `xdg.enable`; `[sv]` neovim plugin `config` fragments default to Lua (`type = "lua"`); `[sv]` `programs.neovim.withPython3`/`withRuby` default false; `[sv]` `wayland.windowManager.hyprland.configType` defaults to `"lua"` instead of `"hyprlang"`; `[sv]` `gtk.gtk4.theme` no longer mirrors `gtk.theme`; `[sv]` `programs.firefox.configPath` on Linux moves to XDG; `[sv]` `xdg.userDirs.setSessionVariables` defaults false and `extraConfig` keys drop the `XDG_` prefix; `[sv]` `programs.yazi.shellWrapperName` defaults to `y`; `[sv]` `services.home-manager.autoUpgrade.preSwitchCommands` defaults empty instead of running `nix flake update`.

26.11 ([rl-2611](https://github.com/nix-community/home-manager/blob/master/docs/release-notes/rl-2611.md)):

- Compatibility aliases and conversions that warned in earlier releases are removed: configurations using the old options now fail evaluation with an error naming the replacement.
- Git migration: `programs.git.userName`/`userEmail`/`aliases`/`extraConfig` move into `programs.git.settings` (`settings.user.name`, `settings.alias`); `programs.git.signing.gpgPath` renamed to `signing.signer`. Diff tools moved out of `programs.git.*` into their own modules (`programs.delta`, `programs.difftastic`, `programs.riff`, ...); enable git integration explicitly with `programs.<tool>.enableGitIntegration = true` (difftastic: `programs.difftastic.git.enable`).
- Same wave for: `programs.gh.*` into `gh.settings` plus `gh.gitCredentialHelper.enable`; `services.mako` into `services.mako.settings` with kebab-case keys; `services.gammastep`/`redshift` into `settings`; `services.picom.opacityRule` renamed to `opacityRules`; `programs.wpaperd` renamed to `services.wpaperd`; `services.gpg-agent.pinentryPackage` renamed to `pinentry.package`.
- zsh: `initExtra` replaced by `initContent`, `initExtraFirst` by `initContent` wrapped in `lib.mkBefore`, `initExtraBeforeCompInit` by `initContent` wrapped in `lib.mkOrder 550`; `enableAutosuggestions` renamed to `autosuggestion.enable`, `enableSyntaxHighlighting` to `syntaxHighlighting.enable`, `zproof` to `zprof`. Relative `dotDir` and `history.path` values are rejected; use absolute paths.
- ssh: the top-level `programs.ssh` options (`forwardAgent`, `controlPath`, ...) are removed; write native directives under `programs.ssh.settings."*"` instead.
- vscode: `programs.vscode.enableUpdateCheck`, `enableExtensionUpdateCheck`, `userSettings`, `userTasks`, `userMcp`, `keybindings`, `extensions`, `languageSnippets`, `globalSnippets` move to `programs.vscode.profiles.default.*`; `immutableExtensionsDir` is replaced by the inverse `mutableExtensionsDir`.
- `programs.fzf` shell integrations now source packaged scripts from `share/fzf`; custom `programs.fzf.package` wrappers must preserve that directory or integrations break.
- `[sv]` `programs.nushell.loadSessionVariables` defaults true: HM manages `env.nu`; migrate custom env content to `programs.nushell.envFile`/`extraEnv`.
- `[sv]` Darwin `programs.firefox.configPath` changes from `Library/Application Support/Firefox` to `Library/Application Support/org.nixos.firefox`; move profile data manually before switching.
- `[sv]` `programs.claude-code.configDir` moves to `${xdg.configHome}/claude` when `home.preferXdgDirectories`; `programs.gradle.home` moves to `${xdg.dataHome}/gradle`.

27.05 (unstable, [rl-2705](https://github.com/nix-community/home-manager/blob/master/docs/release-notes/rl-2705.md)):

- `wayland.windowManager.river` renamed to `river-classic` matching nixpkgs. Launchd agents as a nix-darwin module now use nix-darwin's CA bundle when `NIX_SSL_CERT_FILE`/`SSL_CERT_FILE` are unset; standalone agents prefer `/etc/ssl/certs/ca-certificates.crt`.

## Writing Home Manager modules

Same module system as NixOS. Platform-guard with `lib.hm.assertions.assertPlatform` or `pkgs.stdenv.hostPlatform`. Custom types: `lib.hm.types.dagOf` for ordered entries, `lib.hm.types.gvariant` for dconf. File-generation helper: `lib.hm.generators`. Register modules in `modules/programs/<name>.nix` style: `meta.maintainers`, `enable` option, `package` option with `lib.mkPackageOption` (never hardcode the package), `settings` as RFC 42 freeform over typed settings.

Testing with NMT ([manual](https://nix-community.github.io/home-manager/index.xhtml#sec-tests)): test files live under `tests/modules/<kind>/<name>/`, listed in a `default.nix`. Shape:

```nix
{
  programs.alacritty = {
    enable = true;
    settings.font.size = 12;
  };
  nmt.script = ''
    assertFileExists "home-files/.config/alacritty/alacritty.toml"
    assertFileRegex "home-files/.config/alacritty/alacritty.toml" "size = 12"
  '';
}
```

Assertions: `assertFileExists`, `assertPathNotExists`, `assertFileContent` (diff against expected file), `assertFileRegex`. Stub packages rather than realizing real ones. Combine several cases per evaluation to keep the suite cheap. Run individual tests with `nix-build --pure tests --option allow-import-from-derivation false -A build.<test-name>` in a checkout, or `nix build .#test-<test-name>` to pin the locked nixpkgs; discover names with `nix run .#tests -- -l`. nix-darwin tests instead live in `release.nix` (`nix-build release.nix -A tests` or `-A tests.<name>`) and run sanity checks on module interactions.

## Non-NixOS Linux

- `targets.genericLinux.enable = true` adjusts HM for non-NixOS distributions ([manual](https://nix-community.github.io/home-manager/index.xhtml#sec-usage-gpu-non-nixos)): XDG data dirs point at the distro FHS paths, zsh picks up system fpaths, TERMINFO/NIX_PATH reach user systemd services. The old top-level `nixGL` option is a hard removal error; use `targets.genericLinux.nixGL`. The removed `targets.genericLinux.extraXdgDataDirs` is replaced by `xdg.systemDirs.data`.
- GPU: `targets.genericLinux.gpu` is auto-enabled when `genericLinux.enable` is true and `nixGL.packages` is null (enabling both prints a warning). It builds GPU driver libraries and expects them at `/run/opengl-driver`; activation prints a `sudo .../non-nixos-gpu-setup` command that installs a tmpfiles.d rule so the link survives reboot. This is the sudo-available path.
- Without root use NixGL wrappers: set `targets.genericLinux.nixGL.packages` and wrap programs manually. Trap: wrapped programs cannot launch host-OS programs because the injected graphics libraries leak into children.
- PRIME offload: `targets.genericLinux.nixGL.prime.installScript` installs a `prime-offload` script independent of the rest of NixGL.
- Nvidia on non-NixOS requires `targets.genericLinux.gpu.nvidia.version` matching the host driver exactly.

## nix-darwin

Minimal flake ([README](https://github.com/nix-darwin/nix-darwin/blob/master/README.md)):

```nix
{
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-26.11";
  inputs.nix-darwin = {
    url = "github:nix-darwin/nix-darwin/nix-darwin-26.11";
    inputs.nixpkgs.follows = "nixpkgs";
  };
  outputs = { nix-darwin, ... }: {
    darwinConfigurations.<host> = nix-darwin.lib.darwinSystem {
      modules = [ {
        nixpkgs.hostPlatform = "aarch64-darwin";
        system.stateVersion = 7;
        system.primaryUser = "<user>";
      } ];
    };
  };
}
```

Key facts:

- Branch matching: nix-darwin uses `nix-darwin-26.11` branch names (prefix `nix-darwin-`, not `release-`). Verified upstream: `nix-darwin-24.11`, `nix-darwin-25.05`, `nix-darwin-25.11`, `nix-darwin-26.05`, `nix-darwin-26.11` exist. Since 26.11 the matching nixpkgs branch is `nixpkgs-26.11` (per the nix-darwin README); the `nixpkgs-XX.YY-darwin` naming ended at 26.05: `nixpkgs-26.11-darwin` does not exist.
- `darwin-rebuild` MUST run as root since January 2025: `sudo darwin-rebuild switch --flake <path>` ([CHANGELOG](https://github.com/nix-darwin/nix-darwin/blob/master/CHANGELOG)). All activation scripts run as root; options that used to act on the invoking user now act on `system.primaryUser`, and evaluation errors out if they are set without `system.primaryUser` being defined.
- `system.primaryUser` is transitional; the long-term direction moves per-user settings into `users.users.*` or Home Manager.
- `system.stateVersion` is an integer (currently max 7), unlike NixOS's string. If unset, evaluation fails with an error telling you to set it; the internal default is only there so the error can reference the current maximum. Defaults historically tied to it: stateVersion >= 5 sets build group id 350; >= 6 defaults `environment.darwinConfig` to `/etc/nix-darwin/configuration.nix` (for non-flake systems); >= 7 fixes reversed tmux split bindings (override with `programs.tmux.reverseSplitBindings`).
- `nixpkgs.hostPlatform` is required in new configurations (`"aarch64-darwin"`; `"x86_64-darwin"` only on the 26.05 branch, see below).
- `x86_64-darwin` dropped in nixpkgs 26.11 and later ([rl-2611](https://nixos.org/manual/nixpkgs/stable/release-notes#x86_64-darwin-26.11)): no binary cache, evaluation error pointing to 26.05. nix-darwin's README states 26.05 was the last release supporting Intel Macs; use `nix-darwin-26.05` with `nixpkgs-26.05-darwin` there. 26.05 is supported until end of 2026.
- `nix.enable`: when true (default) nix-darwin takes ownership of the nix-daemon launchd daemon and `_nixbld*` users and only supports multi-user daemon installs. Conflicts with Determinate Nix installations, which manage their own daemon: either set `nix.enable = false`, or import `inputs.determinate.darwinModules.default` and set `determinateNix.enable = true`, writing custom nix.conf settings through `determinateNix.customSettings` (they land in `/etc/nix/nix.custom.conf`). When nix-darwin manages nix.conf it tolerates known stock hashes of Determinate and Lix installer files but aborts activation on unknown custom content in `/etc/nix/nix.custom.conf`, with instructions to migrate the settings into `nix.*` options ([source](https://github.com/nix-darwin/nix-darwin/blob/master/modules/nix/default.nix)).
- `nix.linux-builder.enable` runs the linux-builder VM for building Linux packages (requires `nix.enable`; configure the guest through `nix.linux-builder.config` directly, e.g. `virtualisation.cores`; the old `modules` option was removed).
- Homebrew module (`homebrew.enable`): generates a Brewfile and runs `brew bundle` on activation. 2026 rewrite ([CHANGELOG](https://github.com/nix-darwin/nix-darwin/blob/master/CHANGELOG)): `homebrew.brewPrefix` removed in favor of `homebrew.prefix`, which means the prefix (`/opt/homebrew`) not the bin dir; `homebrew.whalebrews` removed; `lockfiles`/`noLock` inert because Homebrew Bundle dropped lockfile support; new entry types `homebrew.goPackages`, `cargoPackages`, `vscode`; shell integration options `enableBashIntegration`/`enableFishIntegration`/`enableZshIntegration`.
- `homebrew.onActivation.cleanup` default `"none"` leaves unlisted packages installed. `"check"` (added 2026) aborts activation listing unlisted packages without removing them. `"uninstall"` removes anything not listed in the Brewfile; `"zap"` additionally removes cask data files. `"uninstall"` and `"zap"` delete real user data when the configuration is incomplete.
- `system.defaults.*` writes macOS preferences (`system.defaults.NSGlobalDomain.AppleShowAllExtensions`, `dock`, `finder`, `trackpad`, `menuExtraClock`, `controlcenter`, `WindowManager`, ...). Values apply through activation-time `defaults write` for `system.primaryUser`. Some keys only apply after logout/restart.
- `launchd.agents` and `launchd.daemons` at system level write `/Library/LaunchAgents`/`/Library/LaunchDaemons` plists. Agents load per user session, daemons run as root or `UserName`.
- Touch ID for sudo: current name is `security.pam.services.sudo_local.touchIdAuth` (the older `security.pam.enableSudoTouchIdAuth` is renamed away). `security.pam.services.sudo_local.watchIdAuth` enables Apple Watch sudo separately; editing `/etc/pam.d/sudo_local` manually is lost on macOS updates, this option is the durable path.
- macOS upgrades: major upgrades rewrite `/etc/zshrc` and `/etc/bashrc`, breaking the Nix daemon shell hook, and may reset `/etc/pam.d` and launchd plists. Fix: re-run `sudo darwin-rebuild switch`; if the daemon hook vanished, restore the Nix lines in `/etc/zshrc` (`# Nix` block) or reinstall Nix. The `nix.enable` path also re-asserts the daemon plist on activation.
- Uninstall: `sudo nix run nix-darwin#darwin-uninstaller`.

## Shared-config pattern

One flake can expose all three configuration kinds; share user configuration through plain modules:

```nix
{
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.11";
    nixpkgs-darwin.url = "github:NixOS/nixpkgs/nixpkgs-26.11";
    home-manager.url = "github:nix-community/home-manager/release-26.11";
    home-manager.inputs.nixpkgs.follows = "nixpkgs";
    nix-darwin.url = "github:nix-darwin/nix-darwin/nix-darwin-26.11";
    nix-darwin.inputs.nixpkgs.follows = "nixpkgs-darwin";
  };
  outputs = { nixpkgs, nixpkgs-darwin, home-manager, nix-darwin, ... }:
    let
      userModule = { pkgs, lib, ... }: {
        home.stateVersion = "26.11";
        programs.git.enable = true;
        home.packages = with pkgs; [ ripgrep fd ]
          ++ lib.optionals pkgs.stdenv.hostPlatform.isLinux [ strace ]
          ++ lib.optionals pkgs.stdenv.hostPlatform.isDarwin [ ];
      };
    in
    {
      nixosConfigurations.<host> = nixpkgs.lib.nixosSystem {
        system = "x86_64-linux";
        modules = [
          home-manager.nixosModules.home-manager
          { users.users.<user>.isNormalUser = true; home-manager.users.<user> = userModule; }
        ];
      };
      darwinConfigurations.<host> = nix-darwin.lib.darwinSystem {
        modules = [
          home-manager.darwinModules.home-manager
          {
            nixpkgs.hostPlatform = "aarch64-darwin";
            system.stateVersion = 7;
            system.primaryUser = "<user>";
            users.users.<user>.home = "/Users/<user>";
            home-manager.users.<user> = userModule;
          }
        ];
      };
      homeConfigurations."<user>" = home-manager.lib.homeManagerConfiguration {
        pkgs = nixpkgs.legacyPackages.x86_64-linux;
        modules = [
          userModule
          { home.username = "<user>"; home.homeDirectory = "/home/<user>"; }
        ];
      };
    };
}
```

Rules:

- Conditionalize inside modules with `pkgs.stdenv.hostPlatform.isDarwin` / `isLinux` (or `lib.optionals` on package lists). This is safe because the module system fixes `pkgs` before evaluating most config.
- NEVER write `imports = lib.optional pkgs.stdenv.hostPlatform.isDarwin ./darwin.nix`: `imports` is resolved before `pkgs` exists, producing infinite recursion or "infinite recursion encountered" evaluation errors. Move the condition inside the imported module using `lib.mkIf pkgs.stdenv.hostPlatform.isDarwin { ... }` on the config body instead, or split modules by hand at the call site.
- Keep `nixpkgs` input versions aligned across all three branches; mixing unstable HM with stable nixpkgs is the most common evaluation failure.
