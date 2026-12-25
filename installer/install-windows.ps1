# PocketCode installer for Windows 10/11.
#
# PocketCode runs programs through a Linux terminal (pty), which Windows lacks, so it runs
# inside WSL2 (Ubuntu) and you open it in your normal Windows browser. This script:
#   1. installs WSL2 + Ubuntu if they are missing (Windows then needs a restart: run this script again),
#   2. downloads PocketCode inside Ubuntu and runs installer/install-linux.sh there.
#
# Safe to run more than once.
#
# Run in PowerShell:
#   powershell -ExecutionPolicy Bypass -File install-windows.ps1

[CmdletBinding()]
param(
    [string]$RepoUrl = 'https://github.com/dnggr/pocketcode.git',
    [string]$Branch = ''
)

$ErrorActionPreference = 'Stop'

function Write-Ok([string]$Message) { Write-Host "[ OK ] $Message" }
function Write-Fail([string]$Message) { Write-Host "[FAIL] $Message" }
function Write-Info([string]$Message) { Write-Host "       $Message" }

function Test-Admin {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

# wsl.exe prints UTF-16 by default, which PowerShell reads as text full of NUL characters.
# WSL_UTF8 fixes that on current WSL; stripping NULs covers older versions.
function Invoke-WslText {
    param([string[]]$Arguments)
    $env:WSL_UTF8 = '1'
    # Windows PowerShell 5.1 turns anything a program writes to a redirected stderr into a
    # terminating error when the preference is 'Stop'. Here stderr is just noise to drop.
    $ErrorActionPreference = 'Continue'
    $output = & wsl @Arguments 2>$null
    $code = $LASTEXITCODE
    $lines = @($output | ForEach-Object { ("$_" -replace "`0", '').Trim() } | Where-Object { $_ -ne '' })
    return [pscustomobject]@{ ExitCode = $code; Lines = $lines }
}

function Test-WslAvailable {
    if (-not (Get-Command wsl -ErrorAction SilentlyContinue)) { return $false }
    $status = Invoke-WslText @('--status')
    return ($status.ExitCode -eq 0)
}

# Name of the installed Ubuntu distribution ("Ubuntu", "Ubuntu-24.04", ...), or $null.
function Get-UbuntuDistro {
    $list = Invoke-WslText @('--list', '--quiet')
    if ($list.ExitCode -ne 0) { return $null }
    $names = @($list.Lines | Where-Object { $_ -match '^Ubuntu' })
    if ($names.Count -eq 0) { return $null }
    return $names[0]
}

# WSL version (1 or 2) of a distribution, or 0 when it cannot be read.
function Get-DistroVersion {
    param([string]$Distro)
    $list = Invoke-WslText @('--list', '--verbose')
    foreach ($line in $list.Lines) {
        $fields = @(($line -replace '^\*', '').Trim() -split '\s+')
        if ($fields.Count -ge 3 -and $fields[0] -eq $Distro) {
            $version = 0
            if ([int]::TryParse($fields[$fields.Count - 1], [ref]$version)) { return $version }
        }
    }
    return 0
}

# The functions below print as they go and return nothing: wsl.exe is called directly, so its
# output and prompts reach the console. The result is left in $script:ExitCode.
$script:ExitCode = 0

# WSL itself is missing: needs administrator rights and a restart.
function Install-Wsl {
    if (-not (Test-Admin)) {
        Write-Fail 'WSL2 is not installed, and installing it needs administrator rights.'
        Write-Info 'Right-click PowerShell, choose "Run as administrator", and run this script again.'
        $script:ExitCode = 1
        return
    }
    Write-Host 'Installing WSL2 and Ubuntu. This can take several minutes...'
    & wsl --install -d Ubuntu
    if ($LASTEXITCODE -ne 0) {
        Write-Fail 'wsl --install failed.'
        Write-Info 'Check that virtualization is enabled in the BIOS/UEFI and that Windows is up to date,'
        Write-Info 'then run this script again.'
        $script:ExitCode = 1
        return
    }
    Write-Ok 'WSL2 and Ubuntu installed.'
    Write-Host ''
    Write-Host 'NEXT:'
    Write-Host '  1. Restart Windows.'
    Write-Host '  2. Ubuntu opens by itself after the restart (or open "Ubuntu" from the Start menu).'
    Write-Host '     Create the username and password it asks for.'
    Write-Host '  3. Run this script again, as the same Windows user who will use PocketCode.'
}

# WSL works but this Windows user has no Ubuntu yet. Distributions belong to one Windows user,
# so this must not be done from another (administrator) account, and it needs no restart.
function Install-Ubuntu {
    Write-Host 'Installing Ubuntu for this Windows user. This can take several minutes...'
    Write-Info 'If it asks for a new UNIX username and password, create them, then type: exit'
    & wsl --install -d Ubuntu
    if ($LASTEXITCODE -ne 0) {
        Write-Fail 'wsl --install -d Ubuntu failed.'
        Write-Info 'Install "Ubuntu" from the Microsoft Store instead, open it once, then run this script again.'
        $script:ExitCode = 1
        return
    }
    Write-Ok 'Ubuntu installed.'
    Write-Host ''
    Write-Host 'NEXT:'
    Write-Host '  1. If you have not created an Ubuntu username and password yet, open "Ubuntu" from the'
    Write-Host '     Start menu and create them.'
    Write-Host '  2. Run this script again.'
}

function Invoke-Main {
    $script:ExitCode = 0
    Write-Host '== 1. WSL2 and Ubuntu =='
    if (-not (Test-WslAvailable)) { Install-Wsl; return }

    $distro = Get-UbuntuDistro
    if (-not $distro) { Install-Ubuntu; return }
    Write-Ok "Ubuntu found: $distro"

    $version = Get-DistroVersion $distro
    if ($version -eq 1) {
        Write-Host "Converting $distro from WSL 1 to WSL 2..."
        & wsl --set-version $distro 2
        if ($LASTEXITCODE -ne 0) {
            Write-Fail "Could not convert $distro to WSL 2."
            Write-Info "Run:  wsl --set-version $distro 2   and then this script again."
            $script:ExitCode = 1
            return
        }
    }
    Write-Ok 'WSL version 2'

    # A distribution whose first-run setup was skipped runs everything as root. PocketCode would
    # then be installed for root and be missing for the user account created later.
    $who = Invoke-WslText @('-d', $distro, '--', 'id', '-u')
    if ($who.ExitCode -ne 0 -or $who.Lines.Count -eq 0) {
        Write-Fail "Ubuntu did not start."
        Write-Info 'Open "Ubuntu" from the Start menu once, finish its setup, then run this script again.'
        $script:ExitCode = 1
        return
    }
    if ($who.Lines[0] -eq '0') {
        Write-Fail 'Ubuntu has no user account yet.'
        Write-Info 'Open "Ubuntu" from the Start menu, create the username and password it asks for,'
        Write-Info 'then run this script again.'
        $script:ExitCode = 1
        return
    }
    Write-Ok 'Ubuntu user account is set up'

    Write-Host '== 2. PocketCode inside Ubuntu =='
    Write-Info 'Ubuntu will ask for the password you created (for sudo).'
    # The repository is cloned inside Ubuntu so the shell scripts keep Unix line endings.
    # The command below deliberately contains no double quotes and no $ signs: Windows PowerShell
    # mangles both when it passes an argument to a native program such as wsl.exe.
    $branchArg = ''
    if ($Branch -ne '') { $branchArg = "-b '$Branch' " }
    $update = "git -C ~/pocketcode pull --ff-only || echo '[WARN] Could not update ~/pocketcode; using the copy that is already there.'"
    $script = @(
        'set -e',
        'sudo apt-get update',
        'sudo apt-get install -y git',
        "if [ -d ~/pocketcode/.git ]; then $update; else git clone $branchArg'$RepoUrl' ~/pocketcode; fi",
        'bash ~/pocketcode/installer/install-linux.sh'
    ) -join '; '
    & wsl -d $distro -- bash -lc $script
    if ($LASTEXITCODE -ne 0) {
        Write-Fail 'The Linux installer reported a problem (see the [FAIL] lines above).'
        Write-Info "Fix it, then run this script again. To look around: wsl -d $distro"
        $script:ExitCode = 1
        return
    }
    Write-Ok 'PocketCode installed inside Ubuntu'

    Write-Host ''
    Write-Host 'To use PocketCode:'
    Write-Host "  1. Open Ubuntu (Start menu), or run:  wsl -d $distro"
    Write-Host '  2. In Ubuntu, run:  pocketcode start'
    Write-Host '  3. In your Windows browser, open the address it prints (it ends in the key of the editor).'
    Write-Host '  Keep the Ubuntu window open while you work: closing it lets Windows stop PocketCode.'
}

# Run unless the file is being dot-sourced (which is how it is tested).
if ($MyInvocation.InvocationName -ne '.') {
    Invoke-Main
    exit $script:ExitCode
}
