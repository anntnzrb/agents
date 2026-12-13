import { readFile, stat } from "node:fs/promises";
import { runCommand } from "./runner.ts";

/** Windows evidence source. Windows evidence sections come from a batched,
 * read-only PowerShell plan: collectors request named sections, requests made
 * in the same tick coalesce, planned lanes run one process each, and each lane
 * script returns one JSON document. The same path serves native Windows (win32)
 * and the Windows host seen from inside WSL through interop, so no Windows
 * collector may read node:os (inside WSL that describes the Linux VM, not the
 * host).
 *
 * The script is fed on stdin through a fixed -EncodedCommand bootstrap: no
 * command-line length limit, no quoting, no script file (execution policy
 * governs script files, not -EncodedCommand), and UTF-8 in both directions.
 * It is written for Windows PowerShell 5.1 and runs unchanged on PowerShell 7. */

export type WindowsSection =
  | "os"
  | "cpu"
  | "memory"
  | "pagefile"
  | "processes"
  | "disks"
  | "storage"
  | "network"
  | "battery"
  | "power"
  | "startup"
  | "services"
  | "updates"
  | "security"
  | "reliability"
  | "devices"
  | "registry"
  | "wsl";

export interface SectionResult {
  readonly ok: boolean;
  readonly ms?: number;
  readonly data?: unknown;
  readonly error?: string;
  /** Sub-sources that failed inside an otherwise successful section (usually
   * because they require administrator rights). */
  readonly missing?: readonly string[];
}

export interface WindowsBatch {
  readonly meta: {
    readonly psVersion?: string;
    readonly psEdition?: string;
    readonly elevated?: boolean;
  };
  readonly sections: Readonly<Partial<Record<WindowsSection, SectionResult>>>;
  /** Which host path produced the data: native Windows or WSL interop. */
  readonly via: WindowsVia;
  readonly shell: string;
}

export type WindowsVia = "native" | "wsl-interop";

/** Command runner seam shared with probes.ts. `input` is written to stdin. */
export type PsRunner = (
  command: string,
  args: readonly string[],
  timeoutMs: number,
  input?: string,
) => Promise<{ stdout: string; stderr: string; exitCode: number }>;

export const WINDOWS_BATCH_TIMEOUT_MS = 120_000;
const WINDOWS_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

// Runs before the real script: silence progress records (they leak as CLIXML
// on stderr), force UTF-8 on both pipes, then execute stdin as one script block.
const BOOTSTRAP =
  "$ProgressPreference='SilentlyContinue';" +
  "[Console]::InputEncoding=[Text.UTF8Encoding]::new($false);" +
  "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);" +
  "$s=[Console]::In.ReadToEnd();& ([scriptblock]::Create($s))";

export function encodedBootstrap(): string {
  return Buffer.from(BOOTSTRAP, "utf16le").toString("base64");
}

export function psArgs(): readonly string[] {
  return ["-NoProfile", "-NonInteractive", "-EncodedCommand", encodedBootstrap()];
}

// --- the PowerShell script ---------------------------------------------------
// Rules for editing: PS 5.1 syntax only (no ??, no ternary, no -AsArray); never
// write `${` or a backtick (this is a JS template literal); every section returns
// one [ordered] hashtable; arrays live inside hashtable values; dates leave as
// ISO-8601 UTC strings; enums are cast to [string] or [int] explicitly; user
// profile prefixes are rewritten to %USERPROFILE%.
const PS_PRELUDE = String.raw`
$ErrorActionPreference = 'Stop'
$up = $env:USERPROFILE
$script:miss = @()
function Iso($d) { if ($null -eq $d) { return $null }; try { return ([datetime]$d).ToUniversalTime().ToString('o') } catch { return $null } }
function Red([string]$p) { if ([string]::IsNullOrEmpty($p)) { return $p }; $quote = ''; $rest = $p; if ($rest.StartsWith('"')) { $quote = '"'; $rest = $rest.Substring(1) }; if ($up -and $rest.StartsWith($up, [StringComparison]::OrdinalIgnoreCase)) { return $quote + '%USERPROFILE%' + $rest.Substring($up.Length) }; return $p }
function T([scriptblock]$b, [string]$n) { try { & $b } catch { $script:miss += $n } }
function RegVal($path, $name) { try { $v = (Get-ItemProperty -LiteralPath $path -Name $name -ErrorAction Stop).$name; return $v } catch { return $null } }
function Cim($class) { Get-CimInstance -ClassName $class -OperationTimeoutSec 20 }
# Directory enumeration reads the size without opening the file, so in-use
# system files (pagefile.sys, swapfile.sys, registry hives) still report it.
function Size($path) { try { $f = Get-ChildItem -LiteralPath ([IO.Path]::GetDirectoryName($path)) -Filter ([IO.Path]::GetFileName($path)) -Force -File -ErrorAction Stop | Select-Object -First 1; if ($f) { return [int64]$f.Length }; return $null } catch { return $null } }
function NoEvents($e) { return ([string]$e.FullyQualifiedErrorId) -like 'NoMatchingEventsFound*' }
function Events($h) {
  try { return ,@(Get-WinEvent -FilterHashtable $h -MaxEvents 500 -ErrorAction Stop) }
  catch { if (NoEvents $_) { return ,@() }; $script:miss += ([string]$h.LogName + ':' + ([string]($h.Id -join ','))); return $null }
}
function EvSummary($list) {
  if ($null -eq $list) { return $null }
  $latest = $null; if ($list.Count -gt 0) { $latest = Iso $list[0].TimeCreated }
  return [ordered]@{ count = [int]$list.Count; latest = $latest; capped = ($list.Count -ge 500) }
}

function S_os {
  $o = Cim Win32_OperatingSystem
  $cs = T { Cim Win32_ComputerSystem } 'Win32_ComputerSystem'
  $cv = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
  $p = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
  $man = $null; $model = $null; $pcType = $null; $hv = $null
  if ($cs) { $man = [string]$cs.Manufacturer; $model = [string]$cs.Model; $pcType = [int]$cs.PCSystemType; $hv = [bool]$cs.HypervisorPresent }
  return [ordered]@{
    caption = [string]$o.Caption; version = [string]$o.Version; build = [string]$o.BuildNumber
    ubr = RegVal $cv 'UBR'; displayVersion = RegVal $cv 'DisplayVersion'; editionId = RegVal $cv 'EditionID'
    architecture = [string]$env:PROCESSOR_ARCHITECTURE
    installDate = Iso $o.InstallDate; lastBoot = Iso $o.LastBootUpTime; now = Iso (Get-Date)
    manufacturer = $man; model = $model; pcSystemType = $pcType; hypervisorPresent = $hv
    fastStartup = RegVal 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Power' 'HiberbootEnabled'
    hibernateEnabled = RegVal 'HKLM:\SYSTEM\CurrentControlSet\Control\Power' 'HibernateEnabled'
    secureBoot = RegVal 'HKLM:\SYSTEM\CurrentControlSet\Control\SecureBoot\State' 'UEFISecureBootEnabled'
    systemDrive = [string]$env:SystemDrive
    elevated = $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  }
}

function S_cpu {
  $p = @(Cim Win32_Processor)
  $sys = T { Cim Win32_PerfFormattedData_PerfOS_System } 'Win32_PerfFormattedData_PerfOS_System'
  $cores = 0; $logical = 0; $load = @()
  foreach ($c in $p) { $cores += [int]$c.NumberOfCores; $logical += [int]$c.NumberOfLogicalProcessors; if ($null -ne $c.LoadPercentage) { $load += [int]$c.LoadPercentage } }
  $first = $p | Select-Object -First 1
  $q = $null; $th = $null; $pr = $null
  if ($sys) { $q = [int]$sys.ProcessorQueueLength; $th = [int]$sys.Threads; $pr = [int]$sys.Processes }
  return [ordered]@{
    name = ([string]$first.Name).Trim(); sockets = $p.Count; cores = $cores; logical = $logical
    currentMHz = [int]$first.CurrentClockSpeed; maxMHz = [int]$first.MaxClockSpeed
    loadPercentage = @($load); queueLength = $q; threads = $th; processes = $pr
  }
}

function S_memory {
  $o = Cim Win32_OperatingSystem
  $m = T { Cim Win32_PerfFormattedData_PerfOS_Memory } 'Win32_PerfFormattedData_PerfOS_Memory'
  $r = [ordered]@{
    totalBytes = [int64]$o.TotalVisibleMemorySize * 1024
    freeBytes = [int64]$o.FreePhysicalMemory * 1024
    commitLimitBytes = [int64]$o.TotalVirtualMemorySize * 1024
    commitFreeBytes = [int64]$o.FreeVirtualMemory * 1024
    pagingFilesBytes = [int64]$o.SizeStoredInPagingFiles * 1024
    pagingFilesFreeBytes = [int64]$o.FreeSpaceInPagingFiles * 1024
  }
  if ($m) {
    $r.availableBytes = [int64]$m.AvailableBytes
    $r.committedBytes = [int64]$m.CommittedBytes
    $r.perfCommitLimitBytes = [int64]$m.CommitLimit
    $r.cacheBytes = [int64]$m.CacheBytes
    $r.poolNonpagedBytes = [int64]$m.PoolNonpagedBytes
    $r.poolPagedBytes = [int64]$m.PoolPagedBytes
    $r.modifiedPageListBytes = [int64]$m.ModifiedPageListBytes
    $r.standbyBytes = [int64]$m.StandbyCacheCoreBytes + [int64]$m.StandbyCacheNormalPriorityBytes + [int64]$m.StandbyCacheReserveBytes
    $r.pagesPerSec = [int64]$m.PagesPersec
  }
  return $r
}

function S_pagefile {
  $cs = Cim Win32_ComputerSystem
  $usage = @(Cim Win32_PageFileUsage | ForEach-Object { [ordered]@{ path = [string]$_.Name; allocatedMB = [int64]$_.AllocatedBaseSize; currentUsageMB = [int64]$_.CurrentUsage; peakUsageMB = [int64]$_.PeakUsage; temporary = [bool]$_.TempPageFile } })
  $settings = @(T { Cim Win32_PageFileSetting } 'Win32_PageFileSetting' | ForEach-Object { [ordered]@{ path = [string]$_.Name; initialMB = [int64]$_.InitialSize; maximumMB = [int64]$_.MaximumSize } })
  $mm = 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Memory Management'
  $cc = 'HKLM:\SYSTEM\CurrentControlSet\Control\CrashControl'
  $pf = RegVal $mm 'PagingFiles'
  $pfList = @(); if ($null -ne $pf) { $pfList = @($pf | Where-Object { $_ }) }
  return [ordered]@{
    automaticManaged = [bool]$cs.AutomaticManagedPagefile
    usage = $usage; settings = $settings; registryPagingFiles = $pfList
    clearAtShutdown = RegVal $mm 'ClearPageFileAtShutdown'
    crashDumpEnabled = RegVal $cc 'CrashDumpEnabled'
  }
}

function S_processes {
  $now = Get-Date
  $rows = @(Get-CimInstance -ClassName Win32_Process -OperationTimeoutSec 20 -Property ProcessId,ParentProcessId,Name,ExecutablePath,CreationDate,KernelModeTime,UserModeTime,WorkingSetSize,PrivatePageCount,HandleCount,ThreadCount,SessionId | ForEach-Object {
    $el = $null; if ($_.CreationDate) { $el = [int64]($now - $_.CreationDate).TotalSeconds }
    [ordered]@{
      pid = [int]$_.ProcessId; ppid = [int]$_.ParentProcessId; name = [string]$_.Name; path = Red ([string]$_.ExecutablePath)
      elapsedSeconds = $el; cpuSeconds = [math]::Round(([double]$_.KernelModeTime + [double]$_.UserModeTime) / 1e7, 2)
      workingSetBytes = [int64]$_.WorkingSetSize; privateBytes = [int64]$_.PrivatePageCount
      handles = [int]$_.HandleCount; threads = [int]$_.ThreadCount; sessionId = [int]$_.SessionId
    }
  })
  return [ordered]@{ rows = $rows }
}

function S_disks {
  $ld = @(Get-CimInstance -ClassName Win32_LogicalDisk -Filter 'DriveType=2 OR DriveType=3' -OperationTimeoutSec 20 | ForEach-Object { [ordered]@{ drive = [string]$_.DeviceID; driveType = [int]$_.DriveType; fileSystem = [string]$_.FileSystem; sizeBytes = [int64]$_.Size; freeBytes = [int64]$_.FreeSpace } })
  $pd = @(T { Get-PhysicalDisk } 'Get-PhysicalDisk' | ForEach-Object { [ordered]@{ name = [string]$_.FriendlyName; mediaType = [string]$_.MediaType; busType = [string]$_.BusType; health = [string]$_.HealthStatus; operational = @($_.OperationalStatus | ForEach-Object { [string]$_ }); sizeBytes = [int64]$_.Size } })
  return [ordered]@{ systemDrive = [string]$env:SystemDrive; logical = $ld; physical = $pd }
}

function S_storage {
  $sd = [string]$env:SystemDrive + '\'
  $files = [ordered]@{}
  foreach ($n in @('pagefile.sys', 'hiberfil.sys', 'swapfile.sys')) { $files[$n] = Size (Join-Path $sd $n) }
  $dumps = $null
  $dumpDir = Join-Path $env:SystemRoot 'Minidump'
  if (Test-Path -LiteralPath $dumpDir) {
    $d = @(T { Get-ChildItem -LiteralPath $dumpDir -Filter '*.dmp' -Force } 'Minidump listing')
    $latest = $null; if ($d.Count -gt 0) { $latest = Iso (($d | Sort-Object LastWriteTime -Descending | Select-Object -First 1).LastWriteTime) }
    $dumps = [ordered]@{ count = $d.Count; latest = $latest }
  }
  return [ordered]@{
    systemFiles = $files
    memoryDumpBytes = Size (Join-Path $env:SystemRoot 'MEMORY.DMP')
    minidumps = $dumps
    windowsOldPresent = (Test-Path -LiteralPath (Join-Path $sd 'Windows.old'))
  }
}

function S_network {
  $a = @(T { Get-NetAdapter } 'Get-NetAdapter' | ForEach-Object { [ordered]@{ name = [string]$_.Name; description = [string]$_.InterfaceDescription; status = [string]$_.Status; linkSpeedBps = [int64]$_.Speed; mediaType = [string]$_.MediaType; virtual = [bool]$_.Virtual; mtu = [int]$_.MtuSize } })
  return [ordered]@{ adapters = $a }
}

function S_battery {
  $b = @(Cim Win32_Battery | ForEach-Object { [ordered]@{ name = [string]$_.Name; percent = [int]$_.EstimatedChargeRemaining; statusCode = [int]$_.BatteryStatus; runtimeMinutes = [int64]$_.EstimatedRunTime } })
  $design = @(); $full = @(); $cycles = @()
  if ($b.Count -gt 0) {
    $design = @(T { Get-CimInstance -Namespace root\wmi -ClassName BatteryStaticData -OperationTimeoutSec 10 } 'BatteryStaticData' | ForEach-Object { [int64]$_.DesignedCapacity })
    $full = @(T { Get-CimInstance -Namespace root\wmi -ClassName BatteryFullChargedCapacity -OperationTimeoutSec 10 } 'BatteryFullChargedCapacity' | ForEach-Object { [int64]$_.FullChargedCapacity })
    $cycles = @(T { Get-CimInstance -Namespace root\wmi -ClassName BatteryCycleCount -OperationTimeoutSec 10 } 'BatteryCycleCount' | ForEach-Object { [int64]$_.CycleCount })
  }
  return [ordered]@{ batteries = $b; designedCapacity = $design; fullChargedCapacity = $full; cycleCount = $cycles }
}

function S_power {
  $plan = T { Get-CimInstance -Namespace root\cimv2\power -ClassName Win32_PowerPlan -Filter 'IsActive=TRUE' -OperationTimeoutSec 10 } 'Win32_PowerPlan'
  $planName = $null; if ($plan) { $planName = [string]($plan | Select-Object -First 1).ElementName }
  $thermal = @(T { Cim Win32_PerfFormattedData_Counters_ThermalZoneInformation } 'ThermalZoneInformation' | ForEach-Object { [ordered]@{ zone = [string]$_.Name; temperatureKelvin = [int64]$_.Temperature; passiveLimitPercent = [int64]$_.PercentPassiveLimit; throttleReasons = [int64]$_.ThrottleReasons } })
  $req = $null; $reqExit = $null
  $pc = Join-Path $env:SystemRoot 'System32\powercfg.exe'
  try { $req = @(& $pc /requests 2>&1 | ForEach-Object { [string]$_ } | Select-Object -First 200); $reqExit = $LASTEXITCODE } catch { $script:miss += 'powercfg /requests' }
  return [ordered]@{
    activePlan = $planName
    fastStartup = RegVal 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Power' 'HiberbootEnabled'
    hibernateEnabled = RegVal 'HKLM:\SYSTEM\CurrentControlSet\Control\Power' 'HibernateEnabled'
    thermalZones = $thermal
    requestsLines = $req; requestsExitCode = $reqExit
  }
}

function S_startup {
  $keys = @(
    'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run',
    'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\RunOnce',
    'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Run',
    'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\RunOnce',
    'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run',
    'HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce')
  $entries = @()
  foreach ($k in $keys) {
    $item = $null; try { $item = Get-Item -LiteralPath $k -ErrorAction Stop } catch { }
    if ($item) { foreach ($n in $item.GetValueNames()) { if ($n) { $entries += [ordered]@{ location = $k; name = [string]$n; command = Red ([string]$item.GetValue($n)) } } } }
  }
  $folders = @((Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup'), (Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs\StartUp'))
  foreach ($f in $folders) {
    if (Test-Path -LiteralPath $f) { foreach ($i in @(Get-ChildItem -LiteralPath $f -Force -File -ErrorAction SilentlyContinue)) { if ($i.Name -ne 'desktop.ini') { $entries += [ordered]@{ location = 'StartupFolder'; name = [string]$i.Name; command = [string]$i.Name } } } }
  }
  $disabled = @()
  foreach ($root in @('HKCU:', 'HKLM:')) {
    foreach ($sub in @('Run', 'Run32', 'StartupFolder')) {
      $k = $root + '\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\' + $sub
      $item = $null; try { $item = Get-Item -LiteralPath $k -ErrorAction Stop } catch { }
      if ($item) { foreach ($n in $item.GetValueNames()) { $v = $item.GetValue($n); if ($v -is [byte[]] -and $v.Length -gt 0 -and (($v[0] -band 1) -eq 1)) { $disabled += [string]$n } } }
    }
  }
  $tasks = $null
  $all = T { Get-ScheduledTask } 'Get-ScheduledTask'
  if ($all) {
    $third = @($all | Where-Object { $_.TaskPath -notlike '\Microsoft\*' })
    $tasks = [ordered]@{ total = @($all).Count; thirdParty = $third.Count; thirdPartyEnabled = @($third | Where-Object { [string]$_.State -ne 'Disabled' }).Count; names = @($third | Select-Object -First 40 | ForEach-Object { [string]$_.TaskName }) }
  }
  return [ordered]@{ entries = $entries; disabledNames = $disabled; scheduledTasks = $tasks }
}

function S_services {
  $s = @(Get-CimInstance -ClassName Win32_Service -OperationTimeoutSec 20 -Property Name,DisplayName,StartMode,State,ExitCode,ServiceSpecificExitCode,DelayedAutoStart)
  $auto = @($s | Where-Object { $_.StartMode -eq 'Auto' })
  $stopped = @($auto | Where-Object { $_.State -ne 'Running' } | ForEach-Object { [ordered]@{ name = [string]$_.Name; displayName = [string]$_.DisplayName; state = [string]$_.State; exitCode = [int64]$_.ExitCode; serviceExitCode = [int64]$_.ServiceSpecificExitCode; delayed = [bool]$_.DelayedAutoStart } })
  return [ordered]@{ total = $s.Count; running = @($s | Where-Object { $_.State -eq 'Running' }).Count; automatic = $auto.Count; automaticNotRunning = $stopped }
}

function S_updates {
  $cbs = Test-Path -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending'
  $wu = Test-Path -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired'
  $pfro = RegVal 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager' 'PendingFileRenameOperations'
  $pfroCount = 0; if ($null -ne $pfro) { $pfroCount = @($pfro | Where-Object { $_ }).Count }
  $hf = @(T { Get-HotFix } 'Get-HotFix')
  $dated = @($hf | Where-Object { $null -ne $_.InstalledOn } | Sort-Object InstalledOn -Descending)
  $latestDate = $null; $latestId = $null
  if ($dated.Count -gt 0) { $latestDate = Iso $dated[0].InstalledOn; $latestId = [string]$dated[0].HotFixID }
  $svc = T { Get-Service -Name wuauserv } 'wuauserv'
  $svcStart = $null; if ($svc) { $svcStart = [string]$svc.StartType }
  return [ordered]@{
    rebootPendingCbs = $cbs; rebootRequiredWu = $wu; pendingFileRenames = $pfroCount
    hotfixCount = $hf.Count; latestHotfixDate = $latestDate; latestHotfixId = $latestId
    updateServiceStartType = $svcStart
    pausedUntil = RegVal 'HKLM:\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings' 'PauseUpdatesExpiryTime'
  }
}

function S_security {
  $mp = T { Get-MpComputerStatus } 'Get-MpComputerStatus'
  $def = $null
  if ($mp) { $def = [ordered]@{ serviceEnabled = [bool]$mp.AMServiceEnabled; antivirusEnabled = [bool]$mp.AntivirusEnabled; realTimeProtectionEnabled = [bool]$mp.RealTimeProtectionEnabled; signatureAgeDays = [int]$mp.AntivirusSignatureAge; quickScanAgeDays = [int]$mp.QuickScanAge; tamperProtected = [bool]$mp.IsTamperProtected; runningMode = [string]$mp.AMRunningMode } }
  $av = @(T { Get-CimInstance -Namespace root\SecurityCenter2 -ClassName AntiVirusProduct -OperationTimeoutSec 10 } 'SecurityCenter2' | ForEach-Object { [ordered]@{ name = [string]$_.displayName; productState = [int64]$_.productState } })
  $fw = @(T { Get-NetFirewallProfile } 'Get-NetFirewallProfile' | ForEach-Object { [ordered]@{ profile = [string]$_.Name; enabled = [string]$_.Enabled } })
  $pol = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'
  $bl = $null
  try { $bl = (New-Object -ComObject Shell.Application).NameSpace([string]$env:SystemDrive + '\').Self.ExtendedProperty('System.Volume.BitLockerProtection') } catch { $script:miss += 'BitLockerProtection' }
  return [ordered]@{
    defender = $def; antivirusProducts = $av; firewallProfiles = $fw
    uacEnabled = RegVal $pol 'EnableLUA'; uacConsentPromptBehaviorAdmin = RegVal $pol 'ConsentPromptBehaviorAdmin'
    secureBoot = RegVal 'HKLM:\SYSTEM\CurrentControlSet\Control\SecureBoot\State' 'UEFISecureBootEnabled'
    systemDriveBitLocker = $bl
  }
}

function S_reliability {
  $since = (Get-Date).AddDays(-7)
  $crash = Events @{ LogName = 'Application'; ProviderName = 'Application Error'; Id = 1000; StartTime = $since }
  $hang = Events @{ LogName = 'Application'; ProviderName = 'Application Hang'; Id = 1002; StartTime = $since }
  $top = @()
  if ($null -ne $crash) { $top = @($crash | Group-Object { [string]$_.Properties[0].Value } | Sort-Object Count -Descending | Select-Object -First 10 | ForEach-Object { [ordered]@{ app = [string]$_.Name; count = [int]$_.Count } }) }
  $topHang = @()
  if ($null -ne $hang) { $topHang = @($hang | Group-Object { [string]$_.Properties[0].Value } | Sort-Object Count -Descending | Select-Object -First 10 | ForEach-Object { [ordered]@{ app = [string]$_.Name; count = [int]$_.Count } }) }
  return [ordered]@{
    windowDays = 7
    kernelPower41 = EvSummary (Events @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-Kernel-Power'; Id = 41; StartTime = $since })
    unexpectedShutdown6008 = EvSummary (Events @{ LogName = 'System'; ProviderName = 'EventLog'; Id = 6008; StartTime = $since })
    bugcheck1001 = EvSummary (Events @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-WER-SystemErrorReporting'; Id = 1001; StartTime = $since })
    whea = EvSummary (Events @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-WHEA-Logger'; Level = @(1, 2, 3); StartTime = $since })
    wheaFatal = EvSummary (Events @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-WHEA-Logger'; Level = @(1, 2); StartTime = $since })
    resourceExhaustion2004 = EvSummary (Events @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-Resource-Exhaustion-Detector'; Id = 2004; StartTime = $since })
    # Level 1-3 only: Ntfs 98 is also logged at Information level to say a volume is healthy.
    diskErrors = EvSummary (Events @{ LogName = 'System'; ProviderName = @('disk', 'Ntfs', 'Microsoft-Windows-Ntfs', 'stornvme', 'storahci'); Id = @(7, 11, 51, 55, 98, 129, 153); Level = @(1, 2, 3); StartTime = $since })
    appCrashes = EvSummary $crash; appCrashTop = $top
    appHangs = EvSummary $hang; appHangTop = $topHang
  }
}

function S_devices {
  $d = @(Get-CimInstance -ClassName Win32_PnPEntity -Filter 'ConfigManagerErrorCode <> 0' -OperationTimeoutSec 20 | ForEach-Object { [ordered]@{ name = [string]$_.Name; pnpClass = [string]$_.PNPClass; errorCode = [int]$_.ConfigManagerErrorCode; present = [bool]$_.Present } })
  return [ordered]@{ problemDevices = $d }
}

function S_registry {
  $pl = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList'
  $profiles = @(T { Get-ChildItem -LiteralPath $pl } 'ProfileList')
  $bak = @($profiles | Where-Object { $_.PSChildName -like '*.bak' } | ForEach-Object { [string]$_.PSChildName }).Count
  $orphanProfiles = 0
  foreach ($p in $profiles) {
    if ($p.PSChildName -match '^S-1-5-21-') { $ip = [string]$p.GetValue('ProfileImagePath'); if ($ip -and -not (Test-Path -LiteralPath ([Environment]::ExpandEnvironmentVariables($ip)))) { $orphanProfiles += 1 } }
  }
  $roots = @('HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall', 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall', 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall')
  $total = 0; $orphans = @()
  foreach ($r in $roots) {
    foreach ($k in @(Get-ChildItem -LiteralPath $r -ErrorAction SilentlyContinue)) {
      $name = [string]$k.GetValue('DisplayName'); if (-not $name) { continue }
      $total += 1
      $loc = [string]$k.GetValue('InstallLocation'); $un = [string]$k.GetValue('UninstallString')
      $missing = $false
      if ($loc -and ($loc.Trim('"').Length -gt 3) -and -not (Test-Path -LiteralPath $loc.Trim('"'))) { $missing = $true }
      if (-not $missing -and $un -and ($un -notmatch '(?i)msiexec')) {
        $exe = $null
        if ($un.StartsWith('"')) { $exe = $un.Substring(1).Split('"')[0] } elseif ($un -match '(?i)^(.+?\.exe)') { $exe = $Matches[1] }
        if ($exe -and -not (Test-Path -LiteralPath ([Environment]::ExpandEnvironmentVariables($exe)))) { $missing = $true }
      }
      if ($missing) { $orphans += $name }
    }
  }
  $ifeo = @()
  foreach ($k in @(Get-ChildItem -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options' -ErrorAction SilentlyContinue)) { if ($null -ne $k.GetValue('Debugger')) { $ifeo += [string]$k.PSChildName } }
  $hives = [ordered]@{}
  foreach ($h in @('SOFTWARE', 'SYSTEM', 'COMPONENTS')) { $hives[$h] = Size (Join-Path $env:SystemRoot ('System32\config\' + $h)) }
  $hives['NTUSER.DAT'] = Size (Join-Path $env:USERPROFILE 'NTUSER.DAT')
  $hives['UsrClass.dat'] = Size (Join-Path $env:LOCALAPPDATA 'Microsoft\Windows\UsrClass.dat')
  return [ordered]@{
    profileListBakCount = $bak; orphanProfileCount = $orphanProfiles
    uninstallEntryCount = $total; orphanUninstallCount = $orphans.Count; orphanUninstallNames = @($orphans | Select-Object -First 25)
    imageFileDebuggers = $ifeo
    longPathsEnabled = RegVal 'HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem' 'LongPathsEnabled'
    hiveBytes = $hives
  }
}

function S_wsl {
  $lx = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Lxss'
  $def = RegVal $lx 'DefaultDistribution'
  $distros = @()
  foreach ($k in @(Get-ChildItem -LiteralPath $lx -ErrorAction SilentlyContinue)) {
    $bp = [string]$k.GetValue('BasePath'); if ($bp.StartsWith('\\?\')) { $bp = $bp.Substring(4) }
    $vn = [string]$k.GetValue('VhdFileName'); if (-not $vn) { $vn = 'ext4.vhdx' }
    $vhd = $null; $bytes = $null; $sparse = $null
    if ($bp) { $vhd = Join-Path $bp $vn; try { $i = Get-Item -LiteralPath $vhd -Force -ErrorAction Stop; $bytes = [int64]$i.Length; $sparse = (($i.Attributes -band [IO.FileAttributes]::SparseFile) -ne 0) } catch { } }
    $distros += [ordered]@{ name = [string]$k.GetValue('DistributionName'); version = [int]$k.GetValue('Version'); isDefault = ([string]$k.PSChildName -eq [string]$def); vhdPath = Red $vhd; vhdBytes = $bytes; sparse = $sparse }
  }
  $cfg = Join-Path $env:USERPROFILE '.wslconfig'
  $text = $null; if (Test-Path -LiteralPath $cfg) { $text = [IO.File]::ReadAllText($cfg); if ($text.Length -gt 16384) { $text = $text.Substring(0, 16384) } }
  return [ordered]@{ distributions = $distros; wslconfig = $text }
}
`;

export function buildScript(sections: readonly WindowsSection[]): string {
  const list = sections.map((name) => `'${name}'`).join(",");
  return `${PS_PRELUDE}
$out = [ordered]@{}
$meta = [ordered]@{ psVersion = $PSVersionTable.PSVersion.ToString(); psEdition = [string]$PSVersionTable.PSEdition; elevated = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) }
foreach ($name in @(${list})) {
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $script:miss = @()
  try { $data = & ('S_' + $name); $out[$name] = [ordered]@{ ok = $true; ms = $sw.ElapsedMilliseconds; data = $data; missing = @($script:miss) } }
  catch { $out[$name] = [ordered]@{ ok = $false; ms = $sw.ElapsedMilliseconds; error = [string]$_.Exception.Message; missing = @($script:miss) } }
}
[Console]::Out.Write((ConvertTo-Json -InputObject ([ordered]@{ meta = $meta; sections = $out }) -Depth 8 -Compress))
`;
}

// --- host resolution ---------------------------------------------------------

export interface WindowsHostInfo {
  readonly via: WindowsVia;
  readonly shell: string;
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** Is this Linux process running under WSL with Windows interop enabled? */
export async function wslInteropAvailable(): Promise<boolean> {
  for (const name of ["WSLInterop", "WSLInterop-late"]) {
    if (await isFile(`/proc/sys/fs/binfmt_misc/${name}`)) return true;
  }
  return false;
}

/** Parse /proc/mounts for drvfs mounts (Windows drives inside WSL). */
export function parseDrvfsMounts(text: string): string[] {
  const mounts: string[] = [];
  for (const line of text.split("\n")) {
    const fields = line.split(" ");
    const mountPoint = fields[1];
    const fsType = fields[2];
    const options = fields[3] ?? "";
    if (mountPoint === undefined) continue;
    if (fsType === "drvfs" || (fsType === "9p" && options.includes("aname=drvfs"))) {
      mounts.push(mountPoint.replace(/\\040/g, " "));
    }
  }
  return mounts;
}

const WINDOWS_PS_RELATIVE = "Windows/System32/WindowsPowerShell/v1.0/powershell.exe";

/** Resolve the Windows PowerShell host. Windows PowerShell 5.1 is inbox on
 * every Windows 10/11 and loads the inbox CDXML modules natively, so it is
 * preferred; PowerShell 7 is the fallback for stripped images. */
export async function resolveWindowsHost(
  platform: NodeJS.Platform,
): Promise<WindowsHostInfo | { readonly unavailable: string }> {
  if (platform === "win32") {
    const root = process.env.SystemRoot ?? process.env.windir ?? "C:\\Windows";
    const programFiles = process.env.ProgramFiles ?? "C:\\Program Files";
    const candidates = [
      `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`,
      `${programFiles}\\PowerShell\\7\\pwsh.exe`,
    ];
    for (const candidate of candidates) {
      if (await isFile(candidate)) return { via: "native", shell: candidate };
    }
    return { unavailable: "no Windows PowerShell or PowerShell 7 executable found" };
  }
  if (platform === "linux") {
    if (!(await wslInteropAvailable()))
      return { unavailable: "not a WSL host with Windows interop enabled" };
    let mounts: string[] = [];
    try {
      mounts = parseDrvfsMounts(await readFile("/proc/mounts", "utf8"));
    } catch {
      return { unavailable: "/proc/mounts unreadable" };
    }
    for (const mount of mounts) {
      const candidate = `${mount.replace(/\/$/, "")}/${WINDOWS_PS_RELATIVE}`;
      if (await isFile(candidate)) return { via: "wsl-interop", shell: candidate };
    }
    return { unavailable: "WSL interop is enabled but no drvfs mount exposes powershell.exe" };
  }
  return { unavailable: `Windows host data is not reachable from ${platform}` };
}

// --- batching ----------------------------------------------------------------

export class WindowsUnavailable extends Error {}

export interface WindowsRequestContext {
  readonly platform: NodeJS.Platform;
  readonly runCommand?: PsRunner;
  /** Tests pin the host instead of probing the filesystem. */
  readonly windowsHost?: WindowsHostInfo;
}

interface Pending {
  readonly sections: Set<WindowsSection>;
  readonly deferred: PromiseWithResolvers<WindowsBatch>;
}

const pendingBatches = new Map<unknown, Pending>();
const DEFAULT_RUNNER_KEY = Symbol("default-ps-runner");

const defaultPsRunner: PsRunner = async (command, args, timeoutMs, input) => {
  const result = await runCommand({
    argv: [command, ...args],
    timeoutMs,
    maxOutputBytes: WINDOWS_MAX_OUTPUT_BYTES,
    ...(input === undefined ? {} : { input }),
  });
  if (result.status === "not-found") throw new WindowsUnavailable(`${command} not found`);
  if (result.status === "timeout" || result.status === "output-limit" || result.status === "error")
    throw new Error(`PowerShell batch failed: ${result.reason ?? result.status}`);
  return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode ?? -1 };
};

/** Parse the batch JSON. PowerShell 5.1 can prefix stray output; the document
 * is the last top-level object, so parse from the first `{"meta"`. */
export function parseBatchOutput(stdout: string): Omit<WindowsBatch, "via" | "shell"> {
  const start = stdout.indexOf('{"meta"');
  if (start < 0) throw new Error("PowerShell batch produced no JSON document");
  const parsed = JSON.parse(stdout.slice(start)) as {
    meta?: WindowsBatch["meta"];
    sections?: WindowsBatch["sections"];
  };
  return { meta: parsed.meta ?? {}, sections: parsed.sections ?? {} };
}

/** Sections whose cmdlets pay a multi-second module load (Defender, Storage,
 * NetAdapter, ScheduledTasks, HotFix, CIM perf classes) run in parallel lanes;
 * one serial process measured ~13 s, four lanes ~4 s. */
const SECTION_LANE: Readonly<Partial<Record<WindowsSection, number>>> = {
  security: 1,
  disks: 2,
  cpu: 2,
  network: 3,
  startup: 3,
  updates: 3,
};

export function planLanes(sections: readonly WindowsSection[]): WindowsSection[][] {
  const lanes = new Map<number, WindowsSection[]>();
  for (const section of sections) {
    const lane = SECTION_LANE[section] ?? 0;
    lanes.set(lane, [...(lanes.get(lane) ?? []), section]);
  }
  return [...lanes.entries()].sort(([a], [b]) => a - b).map(([, group]) => group);
}

async function flush(key: unknown, pending: Pending, ctx: WindowsRequestContext): Promise<void> {
  pendingBatches.delete(key);
  try {
    const host = ctx.windowsHost ?? (await resolveWindowsHost(ctx.platform));
    if ("unavailable" in host) throw new WindowsUnavailable(host.unavailable);
    const run = ctx.runCommand ?? defaultPsRunner;
    const lanes = await Promise.all(
      planLanes([...pending.sections]).map(async (group) => {
        try {
          const output = await run(
            host.shell,
            psArgs(),
            WINDOWS_BATCH_TIMEOUT_MS,
            buildScript(group),
          );
          return parseBatchOutput(output.stdout);
        } catch (error) {
          if (error instanceof WindowsUnavailable) throw error;
          // One failed lane must not erase the others: mark its sections failed.
          const message = error instanceof Error ? error.message : String(error);
          const failed: Omit<WindowsBatch, "via" | "shell"> = {
            meta: {},
            sections: Object.fromEntries(
              group.map((name) => [name, { ok: false, error: message }]),
            ),
          };
          return failed;
        }
      }),
    );
    const sections: Partial<Record<WindowsSection, SectionResult>> = {};
    for (const lane of lanes) Object.assign(sections, lane.sections);
    const meta = lanes.find((lane) => lane.meta.psVersion !== undefined)?.meta ?? {};
    pending.deferred.resolve({ meta, sections, via: host.via, shell: host.shell });
  } catch (error) {
    pending.deferred.reject(error);
  }
}

/** Request sections; all requests issued in the same tick share one lane plan. */
export function requestWindowsSections(
  ctx: WindowsRequestContext,
  sections: readonly WindowsSection[],
): Promise<WindowsBatch> {
  const key = ctx.runCommand ?? DEFAULT_RUNNER_KEY;
  let pending = pendingBatches.get(key);
  if (pending === undefined) {
    const created: Pending = { sections: new Set(), deferred: Promise.withResolvers() };
    pending = created;
    pendingBatches.set(key, created);
    setTimeout(() => void flush(key, created, ctx), 0);
  }
  for (const section of sections) pending.sections.add(section);
  return pending.deferred.promise;
}

// --- pure helpers --------------------------------------------------------------

/** Executable basename from a Windows command line: quoted path, else the text
 * through the first `.exe`, else the first token. Arguments are dropped because
 * they can carry tokens or user paths. */
export function executableName(commandLine: string): string {
  const trimmed = commandLine.trim();
  let path: string;
  if (trimmed.startsWith('"')) {
    path = trimmed.slice(1).split('"')[0] ?? "";
  } else {
    const exe = /^(.+?\.(?:exe|com|bat|cmd|lnk|url|vbs|ps1))(?:\s|$)/i.exec(trimmed);
    path = exe?.[1] ?? trimmed.split(/\s+/)[0] ?? "";
  }
  const base = path.split(/[\\/]/).at(-1)?.trim() ?? "";
  return base.length > 0 ? base : "unknown";
}

/** Allowlisted .wslconfig keys. Other keys (kernel paths, custom options) can
 * carry user paths and are not reported. */
const WSLCONFIG_KEYS = new Set([
  "memory",
  "processors",
  "swap",
  "automemoryreclaim",
  "sparsevhd",
  "networkingmode",
  "guiapplications",
  "nestedvirtualization",
  "dnstunneling",
  "firewall",
  "autoproxy",
]);

export function parseWslConfig(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  let section = "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/[#;].*$/, "").trim();
    if (line.length === 0) continue;
    const header = /^\[([^\]]+)\]$/.exec(line);
    if (header?.[1] !== undefined) {
      section = header[1].trim().toLowerCase();
      continue;
    }
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim().toLowerCase();
    if (!WSLCONFIG_KEYS.has(key)) continue;
    values[`${section}.${key}`] = line.slice(eq + 1).trim();
  }
  return values;
}

/** powercfg /requests: six fixed sections in a fixed order (DISPLAY, SYSTEM,
 * AWAYMODE, EXECUTION, PERFBOOST, ACTIVELOCKSCREEN). Headers are localized, so
 * sections are matched by position; entries start with `[TYPE]`. Only the
 * requester's basename is kept. */
const POWER_REQUEST_SECTIONS = [
  "display",
  "system",
  "awaymode",
  "execution",
  "perfboost",
  "activelockscreen",
] as const;

export interface PowerRequest {
  readonly kind: (typeof POWER_REQUEST_SECTIONS)[number];
  readonly requesterType: string;
  readonly requester: string;
}

export function parsePowerRequests(lines: readonly string[]): PowerRequest[] {
  const requests: PowerRequest[] = [];
  let index = -1;
  for (const raw of lines) {
    const line = raw.trim();
    if (/^[\p{Lu}\p{Lt}][\p{L}\s]*:$/u.test(line) && !line.startsWith("[")) {
      index += 1;
      continue;
    }
    const entry = /^\[([^\]]+)\]\s*(.+)$/.exec(line);
    const kind = POWER_REQUEST_SECTIONS[index];
    if (entry?.[1] !== undefined && entry[2] !== undefined && kind !== undefined) {
      requests.push({
        kind,
        requesterType: entry[1].toUpperCase(),
        requester:
          entry[1].toUpperCase() === "PROCESS" ? executableName(`"${entry[2]}"`) : entry[2],
      });
    }
  }
  return requests;
}

/** Convert an ISO timestamp pair to elapsed seconds, or undefined. */
export function secondsBetween(from: string | null | undefined, to: string | null | undefined) {
  if (from == null || to == null) return undefined;
  const a = Date.parse(from);
  const b = Date.parse(to);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return undefined;
  return Math.round((b - a) / 1000);
}
