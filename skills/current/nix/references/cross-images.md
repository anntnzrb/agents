# Cross-compilation and Images

Read when cross-compiling packages, building static binaries, targeting macOS, or producing container and system images (dockerTools, NixOS disk images). Baseline: nixpkgs 26.11 unless marked otherwise.

## Contents

- Platforms: build, host, target
- Instantiating cross package sets
- Splicing and dependency lists
- Platform predicates
- Emulation and binfmt
- Static linking: `pkgsStatic`, `pkgsMusl`
- Darwin specifics
- dockerTools
- Loading and pushing images
- NixOS images
- Linux builders on macOS

## Platforms: build, host, target

Source: [nixpkgs cross-compilation chapter](https://nixos.org/manual/nixpkgs/stable/#chap-cross).

- `build`: platform the package is compiled on. `host`: platform the built package runs on. `target`: only meaningful for compilers and code-generating tools (GCC, binutils, GHC); the platform their output runs on. Ignore `target` for everything else.
- All three are attribute sets always available as `stdenv.buildPlatform`, `stdenv.hostPlatform`, `stdenv.targetPlatform`.
- Useful fields: `.system` (Nix double like `aarch64-linux`), `.config` (LLVM triple like `x86_64-unknown-linux-gnu`), `.parsed`, `.libc`, `.is*` predicates, `.emulator`/`.emulatorAvailable`.
- A runtime dependency must have the same host platform as the depending package. A build-time dependency runs on the build platform: its host equals the depending package's build. This is why `nativeBuildInputs` (build tools) vs `buildInputs` (linked libraries) is the single most important distinction for cross correctness.
- Full dependency typing is `deps<host><target>` with backwards-compatibility aliases: `nativeBuildInputs` = `depsBuildHost`, `buildInputs` = `depsHostTarget`. Rare ones: `depsBuildBuild` (e.g. `buildPackages.stdenv.cc` when the build itself compiles helper programs), `depsTargetTargetPropagated` (compilers propagating an SDK).

## Instantiating cross package sets

- Fastest path: the `pkgsCross.<name>` attribute tree, e.g. `nix build nixpkgs#pkgsCross.aarch64-multiplatform.hello`, `pkgsCross.raspberryPi.hello`, `pkgsCross.mingwW64.hello` (deprecated alias of `mingw-msvcrt-x86_64`, still resolves with a warning in 26.11), `pkgsCross.aarch64-darwin.hello`. Members come from `lib.systems.examples`.
- Explicit instantiation: `import <nixpkgs> { crossSystem = "aarch64-linux"; }`. `localSystem` defaults impurely to the eval machine and usually does not need to be passed. `crossSystem` can be a string, an attrset with `config`, or a full platform attrset ([cross-building packages](https://nixos.org/manual/nixpkgs/stable/#sec-cross-usage)).
- `localSystem`/`crossSystem` express intent (build vs deploy); `buildPlatform`/`hostPlatform`/`targetPlatform` are the per-derivation realization of that intent. The old `system` and `crossSystem` string arguments are accepted by `pkgs/top-level/impure.nix`; `system` is an alias for `localSystem.system` and cannot be passed together with `localSystem`.
- Inside a cross package set: `buildPackages` (alias of `pkgsBuildHost`) is the package set whose outputs run on the build machine; `targetPackages` (alias of `pkgsTargetTarget`) runs on the target. Use `buildPackages.<tool>` when a build needs a build-machine executable (e.g. `buildPackages.stdenv.cc` in `depsBuildBuild`).

## Splicing and dependency lists

- `callPackage` arguments are drawn from a splice of six package sets (`pkgsBuildBuild`, `pkgsBuildHost`, `pkgsBuildTarget`, `pkgsHostHost`, `pkgsHostTarget`, `pkgsTargetTarget`), implemented in `pkgs/top-level/splice.nix`. `mkDerivation` then picks the correctly-placed derivation for each dependency list ([implementation of dependencies](https://nixos.org/manual/nixpkgs/stable/#ssec-cross-dependency-implementation)).
- Practical consequence: do NOT reach into `pkgsCross.*` or `buildPackages.*` for ordinary library inputs; just sort dependencies into `nativeBuildInputs` vs `buildInputs` correctly and splicing does the rest. Wrong list = wrong architecture = confusing link or exec-format errors.
- Common fixes ([cross-compilation FAQ](https://nixos.org/manual/nixpkgs/stable/#chap-cross)): build system calls unprefixed `cc`/`ar`/`ld` -> patch or pass `makeFlags = [ "CC=${stdenv.cc.targetPrefix}cc" ];`. Meson running host binaries at build time -> add `mesonEmulatorHook` to `nativeBuildInputs` when `!stdenv.buildPlatform.canExecute stdenv.hostPlatform`. Tests that execute host binaries -> guard with `doCheck = stdenv.buildPlatform.canExecute stdenv.hostPlatform;`. Build compiles a helper program to run during the build -> `depsBuildBuild = [ buildPackages.stdenv.cc ];`.

## Platform predicates

- Use `stdenv.hostPlatform.isLinux`, `stdenv.hostPlatform.isDarwin`, `stdenv.hostPlatform.isAarch64`, `stdenv.hostPlatform.libc == "glibc"` etc. State WHICH platform you mean ([platform parameters](https://nixos.org/manual/nixpkgs/stable/#ssec-cross-platform-parameters)). The bare `stdenv.isLinux`/`stdenv.isDarwin` shortcuts still exist and follow the host platform; they silently assume native builds and are a trap in cross builds, so write `hostPlatform`/`buildPlatform` explicitly.
- Static linking check: `stdenv.hostPlatform.isStatic`.

## Emulation and binfmt

- `stdenv.hostPlatform.emulator buildPackages` returns the path of an emulator (qemu-user, wine, wasmtime, or a no-op wrapper when the build machine can run host binaries natively); `stdenv.hostPlatform.emulatorAvailable buildPackages` is the predicate. Use in check phases rather than hardcoding qemu. Probe on x86_64-linux crossing to aarch64-linux: emulator is `<qemu-user>/bin/qemu-aarch64` and `emulatorAvailable` is true.

```nix
{
  doCheck = stdenv.hostPlatform.emulatorAvailable buildPackages;
  checkPhase = ''
    ${stdenv.hostPlatform.emulator buildPackages} ./my-binary --self-test
  '';
}
```

- NixOS system-level emulation for builds: `boot.binfmt.emulatedSystems = [ "aarch64-linux" ];` registers qemu binfmt handlers so the build machine can natively build (slowly) for that architecture as if it were local; `boot.binfmt.addEmulatedSystemsToNixSandbox` (default true) adds the emulated systems to `nix.settings.extra-platforms` and the qemu binaries to the sandbox paths. Prefer real cross-compilation (`pkgsCross`) over emulation for speed; prefer emulation when the build system is too hostile to cross.
- Hydra maintains a limited cross jobset ([hydra cross-trunk](https://hydra.nixos.org/jobset/nixpkgs/cross-trunk), target list in `pkgs/top-level/release-cross.nix`), so common `pkgsCross` targets like `aarch64-multiplatform` and `raspberryPi` are often substitutable instead of compiling GCC from source.

## Static linking: `pkgsStatic`, `pkgsMusl`

- `pkgsStatic` is a package set instantiating nixpkgs with `crossSystem = { isStatic = true; config = ...; }`; on Linux the triple is rewritten to musl (`stage.nix` comments that static glibc could not be made to work), so `pkgsStatic` implies musl on Linux. `pkgsMusl` builds against musl without forcing full static linking. Typical use: `pkgsStatic.hello` for portable or container binaries.
- Static glibc linking is the trap: glibc splits static libs into a separate output and NSS is dlopen-based. When `-static` fails with `cannot find -lc`/`-lm`, add `stdenv.cc.libc.static` to `buildInputs` conditionally on glibc ([static outside isStatic platforms](https://nixos.org/manual/nixpkgs/stable/#cross-static-on-non-static-platform)). musl avoids this class of problem entirely.
- Adapter alternative: the manual points at `stdenvAdapters.makeStatic`/`pkgsStatic` for the general static case. Note that fully static binaries are impossible on Darwin.

## Darwin specifics

Source: [platform notes](https://nixos.org/manual/nixpkgs/stable/#sec-darwin).

- SDK pattern: the default SDK (macOS 14.4 SDK, deployment target 14.0 in 26.11) is enough for almost everything; add `apple-sdk` or a versioned `apple-sdk_14`/`apple-sdk_15`/`apple-sdk_26`/`apple-sdk_27` to `buildInputs` only when a newer SDK is required. When multiple SDK versions end up in the inputs, the highest version is used. Set deployment targets with `darwinMinVersionHook` ([SDK documentation](https://nixos.org/manual/nixpkgs/stable/#sec-darwin-troubleshooting-using-sdks)).
- Legacy framework stubs are GONE: everything under `darwin.apple_sdk`, `darwin.apple_sdk_11_0`, `darwin.apple_sdk_12_3` was removed, along with `overrideSDK` and `apple_sdk_XX.callPackage`. Delete those references. Framework paths that were substituted from `${darwin.apple_sdk.frameworks.X}` become `$SDKROOT/System/Library/Frameworks/X.framework` in `preConfigure` ([dealing with darwin.apple_sdk.frameworks](https://nixos.org/manual/nixpkgs/stable/#sec-darwin-legacy-frameworks)).
- 26.05 was the LAST release supporting `x86_64-darwin`; 26.11 dropped it entirely and users get an error message pointing at 26.05 (maintenance with binaries until end of 2026). Use `aarch64-darwin` or pin nixpkgs 26.05 for Intel Macs ([26.11 release notes](https://nixos.org/manual/nixpkgs/stable/#sec-nixpkgs-release-26.11)).
- Darwin-to-Darwin cross is supported (`crossSystem` or the Darwin entries in `pkgsCross`); cross-compiling to Darwin from Linux is not supported. `darwinMinVersionHook` and the SDK packages support cross-compilation ([Darwin cross-compilation](https://nixos.org/manual/nixpkgs/stable/#sec-darwin-legacy-cross-compilation)).
- Dylib install names: fix with the `fixDarwinDylibNames` hook in `nativeBuildInputs` when tests or dependents fail to load uninstalled dylibs.

## dockerTools

Source: [dockerTools section](https://nixos.org/manual/nixpkgs/stable/#sec-pkgs-dockerTools).

Three builders, not interchangeable:

| Function | Output | When to use |
|---|---|---|
| `dockerTools.buildLayeredImage` | compressed image tarball in the store | default choice: good layer sharing, cacheable |
| `dockerTools.streamLayeredImage` | a script that streams the tarball to stdout | big images, CI: saves disk/IO because the image never lands in the store |
| `dockerTools.buildImage` | single-layer tarball, can run a full VM during build (`runAsRoot`) | when you need imperative setup in a VM; otherwise avoid |

Minimal example ([buildLayeredImage](https://nixos.org/manual/nixpkgs/stable/#ssec-pkgs-dockerTools-buildLayeredImage), evaluates and builds on 26.11):

```nix
{ dockerTools, hello, cacert }:

dockerTools.buildLayeredImage {
  name = "hello";
  tag = "latest";
  contents = [ hello ];
  config = {
    Cmd = [ "/bin/hello" ];
    Env = [ "SSL_CERT_FILE=${cacert}/etc/ssl/certs/ca-bundle.crt" ];
  };
}
```

- `buildLayeredImage` is a thin wrapper that runs the `streamLayeredImage` script into the store and compresses it (`compressor` arg, default `"gz"`, values `none`/`gz`/`zstd`); all other arguments are passed through to `streamLayeredImage`.
- Naming difference: layered builders use `contents`; `buildImage` uses `copyToRoot` (passing `contents` to `buildImage` is deprecated and warns). Contents entries are symlinked into the final customisation layer while their store closure lands in lower layers.
- Reproducibility: `created` (image metadata timestamp) and `mtime` (file mtimes inside layers) both default to `"1970-01-01T00:00:01Z"`, which is what makes images reproducible. `created = "now"` or a non-constant `mtime` destroys reproducibility and layer dedup. With `tag = null` (the default) the tag is derived from the output hash.
- `maxLayers` defaults to 100. When more paths exist than available layers, the popularity-contest algorithm puts the most referenced store paths (glibc etc.) in their own layers and groups the rest, so images share layers with each other. If `fromImage` is set, its layer count is subtracted from `maxLayers`.
- Helpers (add to contents like packages): `dockerTools.binSh` (`/bin/sh` -> interactive bash), `dockerTools.usrBinEnv` (`/usr/bin/env`), `dockerTools.caCertificates` (the cacert bundle in common distro paths), `dockerTools.fakeNss` (passwd/group files plus nsswitch for images where binaries look up users). `getProtocolByName` errors mean you need `iana-etc` in contents; TLS unknown-CA errors mean missing `cacert`.
- Non-root users: `fakeNss` only provides root/nobody. For real users use `dockerTools.shadowSetup` inside `fakeRootCommands` with `enableFakechroot = true`, then `useradd`/`groupadd`; NEVER combine `fakeNss` and `shadowSetup`. The `uid`/`gid`/`uname`/`gname` args (default `0`/`0`/`"root"`/`"root"`) control ownership of Nix store files in the layer, e.g. `1000`/`1000`/`"user"`/`"user"` for single-user-mode nix in the container. Run as non-root with `config.User = "1000";` regardless.
- `fakeRootCommands` run in a fakeroot environment for chown etc.; static binaries cannot perform privileged operations in `fakeRootCommands` unless `enableFakechroot = true` (which adds proot; Linux only, throws on Darwin).
- `includeNixDB = true` (or `buildLayeredImageWithNixDb`/`buildImageWithNixDb`) registers store paths in an embedded Nix database so nix commands work inside the container.
- `architecture` overrides the OCI arch for multi-arch manifest workflows without cross-compiling; defaults to the architecture of `hostPlatform`.
- `dockerTools.pullImage` pulls a base image into the store as a fixed-output derivation; get `imageDigest` and `hash` from `nix run nixpkgs#nix-prefetch-docker -- --image-name <image> --image-tag <tag>` (defaults to `--os linux --arch amd64`; pass `--arch`/`--os` explicitly for other platforms) ([pullImage](https://nixos.org/manual/nixpkgs/stable/#ssec-pkgs-dockerTools-pullImage)). `fromImage` then composes on top.

## Loading and pushing images

- `dockerTools.buildLayeredImage`/`buildImage` output is a tarball: `docker load -i ./result` or `podman load -i ./result`. `streamLayeredImage` output is an executable script (no output extension; it is itself the script): `./result | docker load` or `./result | podman load`. The manual uses `docker image load` piped from the script path; both forms are equivalent.
- Pushing without the docker daemon: `skopeo copy docker-archive:./result docker://registry.example.com/<image>:<tag>`. With `streamLayeredImage`: `./result | skopeo copy docker-archive:/dev/stdin docker://registry.example.com/<image>:<tag>`. skopeo also handles registry auth and multi-arch manifest lists.
- Nix store paths inside the image are valid at runtime because the closure is embedded; no nix installation needed in the container.

## NixOS images

Source: [building images chapter](https://nixos.org/manual/nixos/stable/#sec-image-nixos-rebuild-build-image).

- Since 25.05 NixOS has first-class image building: `system.build.images` maps variant names to image derivations, and variants are defined/extensible through the `image.modules` option (variant name -> NixOS module). Variants in 26.11 include `amazon`, `azure`, `digital-ocean`, `google-compute`, `hyperv`, `iso`, `iso-installer`, `kexec`, `kubevirt`, `linode`, `lxc`, `oci`, `openstack`, `proxmox`, `proxmox-lxc`, `qemu`, `qemu-efi`, `raw`, `raw-efi`, `sd-card`, `vagrant-virtualbox`, `virtualbox`, `vmware`. Build any of them with `nixos-rebuild build-image --image-variant amazon` (run without arguments to list variants), or evaluate `config.system.build.images.<variant>`.
- Customize per variant like specialisations:

```nix
{
  image.modules.linode = {
    boot.loader.systemd-boot.enable = lib.mkForce false;
  };
}
```

- nixos-generators (nix-community) is DEPRECATED: its README declares the project retired since most formats were upstreamed into nixpkgs in 25.05. Do not use it for new work; use `nixos-rebuild build-image`/`image.modules`. If a migration gap appears (some formats like `install-iso-hyperv` or `kexec-bundle` have documented alternatives in the README rather than direct variants), check the README migration table at <https://github.com/nix-community/nixos-generators>.
- ISO images: import `nixos/modules/installer/cd-dvd/installation-cd-minimal.nix` (or the graphical calamares variants) into a configuration and build `config.system.build.isoImage` (evaluates on 26.11). The installer ISOs are normal NixOS configurations, so custom packages/services just work.
- Most cloud and hypervisor variants build their disk with `nixos/lib/make-disk-image.nix`. For a custom partition layout, import `nixos/modules/image/repart.nix`, which builds the image with `systemd-repart` ([systemd-repart images](https://nixos.org/manual/nixos/stable/#sec-image-repart)).

## Linux builders on macOS

- nix-darwin ships `nix.linux-builder.enable = true;` which runs a NixOS VM (qemu) as a remote builder for `x86_64-linux`/`aarch64-linux` builds, configured through `nix.linux-builder.config` (a NixOS configuration module merged into the builder) and exposed over SSH. `nix.linux-builder.package` defaults to `pkgs.darwin.linux-builder`. This is nix-darwin only; home-manager and flake-parts do not provide it.
- 26.11 adds `darwin.linux-builder-vz`: same idea on Apple's Virtualization.framework via the new `vzvm` package, translating `x86_64-linux` builds with Rosetta instead of emulating, Apple silicon only. The guest boots on demand and powers off after 10 idle minutes, see `virtualisation.vz.idleTimeout` ([NixOS 26.11 release notes](https://nixos.org/manual/nixos/stable/#sec-release-26.11)).
- 26.11: both builders configure the guest daemon for NixOS tests using systemd-nspawn containers: they enable automatic UID allocation, the `auto-allocate-uids` and `cgroups` experimental features, and sandbox access to `/dev/net`. nix-darwin users must additionally add `"uid-range"` and `"devnet"` to `nix.linux-builder.supportedFeatures` so the host can schedule those tests on the builder.
- The builder is the standard answer to "how do I build linux docker images on a Mac": images must be built for `x86_64-linux`/`aarch64-linux`, which requires either this builder, a remote Linux builder, or cross-compilation of the closure (dockerTools images of cross-compiled packages work and are often the faster path for simple closures).
