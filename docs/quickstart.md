# Set up agent configuration

Follow this tutorial to configure and synchronize agent environments, launch wrappers, and harness configuration files.

Sync supports macOS, Linux, and native Windows. On Windows, use the PowerShell 7 steps below instead of the Bash examples.

## Install the required commands

Sync requires Bun. Managed packages and extensions additionally use Node.js and npm; skills and harness Python environments use `uv`.

Install `bun`, `node`, `npm`, `uv`, `git`, `tar`, `curl`, and `jq`.

Confirm that each command is available:

```bash
bun --version
node --version
npm --version
uv --version
git --version
tar --version
curl --version
jq --version
```

Each command prints its version.

## Set up on Windows

Use PowerShell 7 (`pwsh`), not WSL. `powershell.exe` is Windows PowerShell 5.1, which Microsoft has [deprecated](https://support.microsoft.com/en-us/servicing/os/windows/docs/2026/11/kb5137172-windows-powershell-5-1-deprecation); the steps also run there, but new shells should be `pwsh`. Windows supplies `tar.exe` for ZIP releases.

Install native Windows builds of PowerShell 7, Git, Bun, Node.js LTS with npm, and `uv`, then open a new `pwsh` window so the updated `Path` applies:

```powershell
winget install -e --id Microsoft.PowerShell
winget install -e --id Git.Git
winget install -e --id Oven-sh.Bun
winget install -e --id OpenJS.NodeJS.LTS
winget install -e --id astral-sh.uv
```

Update them later with `winget upgrade --all`.

Enable Git long paths before cloning. Managed npm packages nest deeply under `%USERPROFILE%\.cache`, and Windows rejects paths longer than 260 characters unless long paths are enabled:

```powershell
git config --global core.longpaths true
```

Clone and run sync in `pwsh`:

```powershell
git clone https://github.com/anntnzrb/agents.git "$HOME\src\agents"
Set-Location "$HOME\src\agents"
if (!(Test-Path .env)) { Copy-Item .env.example .env }
notepad .env
bun install --cwd sync --frozen-lockfile
bun run --cwd sync sync
$env:Path = "$HOME\.local\bin;$env:Path"
& "$HOME\.local\share\agents\sync-current\sync.exe" --help
```

Keep `.env` private using Windows file permissions. Add `%USERPROFILE%\.local\bin` to your user `Path` for future shells. Use a local NTFS checkout so sync can create directory junctions without administrator rights or Developer Mode. WSL uses its own Linux home and runtime.

If Git reports `Filename too long` or npm fails with `ENAMETOOLONG`, also set the `LongPathsEnabled` registry value to `1` from an elevated `pwsh`, then restart the shell:

```powershell
New-ItemProperty -Path 'HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem' -Name LongPathsEnabled -Value 1 -PropertyType DWORD -Force
```

Continue with [Start a harness](#start-a-harness).

## Clone the repository

Clone the repository at the path that sync expects:

```bash
git clone https://github.com/anntnzrb/agents.git ~/src/agents
cd ~/src/agents
```

The shell is now in `~/src/agents`.

Enable the repository's [Git hooks](../.githooks/README.md), which run the sync quality gates and selected repository checks:

```bash
git config --local core.hooksPath .githooks
```

## Configure shared environment variables

Copy the shared environment template if `.env` does not exist yet, restrict access, and edit the file:

```bash
if [ ! -e .env ]; then cp .env.example .env; fi
chmod 600 .env
$EDITOR .env
```

The repository root `.env` provides default environment variables that `sync` forwards to child processes of launched harnesses. Parent-process environment variables override values in this file.

## Generate the runtime files

Run sync from the repository root:

```bash
bun run --cwd sync sync
```

Sync installs its own runtime under `~/.local/share/agents/`, publishes harness configuration files and tool configs, and generates launch wrappers in `~/.local/bin/`. Run the same command after editing local configuration. Wrappers install their package on first launch; `~/.local/share/agents/sync-current/sync job refresh-packages` updates installed harness and tool packages.

## Verify gateway connectivity

Sync checks `gateway.base_url` in `agents.toml` before publishing endpoint templates to harnesses. Query the model endpoint directly:

```bash
base_url="$(bun -e 'console.log(Bun.TOML.parse(await Bun.file("agents.toml").text()).gateway.base_url)')"
curl -fsS "$base_url/models" | jq -e '.data | type == "array" and length > 0'
```

`jq` prints `true` when the external gateway is reachable and responding.

## Start a harness

Choose an adapter whose source directory exists under `harnesses/` and whose `platforms` field includes your host. Read its launcher in `sync/src/domain/HarnessAdapters.ts`, then run that wrapper command (for example `codex`, `pi`, or `omp`).

The wrapper hands the command to the installed sync runtime, which launches the cached harness package with your arguments; it syncs and installs the requested package only if the cache is missing or invalid. The wrapper exits with the harness exit status.
