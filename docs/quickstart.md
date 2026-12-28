# Set up agent configuration



Sync supports macOS, Linux, and native Windows. On Windows, use the PowerShell 7 steps below instead of the Bash examples.

## Install the required commands

On macOS or Linux, install Bun, Node.js with npm, uv, Git, tar, unzip, curl, and jq. Continue with [Clone the repository](#clone-the-repository).

## Set up on Windows

Use PowerShell 7 (`pwsh`) for native Windows. WSL uses the Linux setup.

Install native Windows builds of PowerShell 7, Git, Bun, Node.js LTS with npm, and `uv`, then open a new `pwsh` window so the updated `Path` applies:

```powershell
winget install -e --id Microsoft.PowerShell
winget install -e --id Git.Git
winget install -e --id Oven-sh.Bun
winget install -e --id OpenJS.NodeJS.LTS
winget install -e --id astral-sh.uv
```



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
bun install --cwd sync --frozen-lockfile
bun run --cwd sync sync
```

Sync installs its own runtime under `~/.local/share/agents/`, publishes harness configuration files and tool configs, generates launch wrappers in `~/.local/bin/`, and installs the latest managed harness and tool packages. Run the same command after editing local configuration.

## Verify gateway connectivity

Sync checks `gateway.base_url` in `agents.toml` before publishing endpoint templates to harnesses. Query the model endpoint directly:

```bash
base_url="$(bun -e 'console.log(Bun.TOML.parse(await Bun.file("agents.toml").text()).gateway.base_url)')"
curl -fsS "$base_url/models" | jq -e '.data | type == "array" and length > 0'
```

`jq` prints `true` when the external gateway is reachable and responding.

## Start a harness

Choose an adapter whose source directory exists under `harnesses/` and whose `platforms` field includes your host. Read its launcher in `sync/src/domain/HarnessAdapters.ts`, then run that wrapper command (for example `codex`, `pi`, or `omp`).
