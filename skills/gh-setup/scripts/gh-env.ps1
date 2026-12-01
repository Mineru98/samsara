# gh-env.ps1 — Windows 진입점.
#
# node 나 python 이 있으면 그 구현으로 라우팅하고, 둘 다 없으면
# 이 파일 안의 폴백으로 감지(detect)와 안내(status/plan/login)까지 처리한다.
# install / config set 은 폴백에서 지원하지 않는다.
#
# 사용: powershell -ExecutionPolicy Bypass -File gh-env.ps1 <detect|status|plan|install|login|config> [args...]

param(
  [Parameter(Position = 0)][string]$Mode = 'detect',
  [Parameter(ValueFromRemainingArguments = $true)][string[]]$Rest
)

$ErrorActionPreference = 'Continue'
$Dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$SettingsDir = Join-Path $HOME '.issue'
$SettingsPath = Join-Path $SettingsDir 'settings.json'
# 구 경로. 새 경로가 없을 때만 읽어서 1회 옮긴다. gh-env.mjs 와 같은 규칙이다.
$LegacySettingsPath = Join-Path (Join-Path $HOME '.issue-plugin') 'settings.json'

function Test-Cmd([string]$name) {
  return [bool](Get-Command $name -ErrorAction SilentlyContinue)
}

# ------------------------------------------------------------------ 라우팅
if (Test-Cmd 'node') {
  & node (Join-Path $Dir 'gh-env.mjs') $Mode @Rest
  exit $LASTEXITCODE
}
elseif (Test-Cmd 'python') {
  & python (Join-Path $Dir 'gh_env.py') $Mode @Rest
  exit $LASTEXITCODE
}
elseif (Test-Cmd 'python3') {
  & python3 (Join-Path $Dir 'gh_env.py') $Mode @Rest
  exit $LASTEXITCODE
}

# ------------------------------------------------------------------ 폴백
# OS·family·arch 는 gh-env.mjs 의 detectOs·normalizeFamily·process.arch 와 같은 값을 낸다.
# $IsWindows 같은 자동 변수는 PowerShell 6+ 에만 있어서 5.1 에서는 $null 이고 windows 로 판정한다.
$OsName = 'windows'
$Distro = $null
$Family = 'windows'
$OnUnix = ($IsLinux -or $IsMacOS)
if ($IsMacOS) { $OsName = 'macos'; $Family = 'macos' }
elseif ($IsLinux) {
  $OsName = if ($env:WSL_DISTRO_NAME -or ((Get-Content -ErrorAction SilentlyContinue /proc/version) -match 'microsoft')) { 'wsl' } else { 'linux' }
  $release = @(Get-Content -ErrorAction SilentlyContinue /etc/os-release)
  $id = ($release | Where-Object { $_ -match '^ID=' } | Select-Object -First 1) -replace '^ID=', '' -replace '"', ''
  $like = ($release | Where-Object { $_ -match '^ID_LIKE=' } | Select-Object -First 1) -replace '^ID_LIKE=', '' -replace '"', ''
  $Distro = if ($id) { "$id".Trim() } else { $null }
  $all = "$id $like".ToLower()
  $Family = if ($all -match '\b(debian|ubuntu|linuxmint|pop|elementary|raspbian)\b') { 'debian' }
  elseif ($all -match '\b(fedora|rhel|centos|rocky|almalinux)\b') { 'fedora' }
  elseif ($all -match '\b(arch|manjaro|endeavouros)\b') { 'arch' }
  elseif ($all -match '\balpine\b') { 'alpine' }
  elseif ($all -match '\b(opensuse|suse|sles)\b') { 'opensuse' }
  else { 'unknown' }
}
try {
  $Arch = switch ([string][System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture) {
    'X64' { 'x64' } 'Arm64' { 'arm64' } 'X86' { 'ia32' } 'Arm' { 'arm' } default { "$_".ToLower() }
  }
}
catch {
  $Arch = if ($env:PROCESSOR_ARCHITECTURE -match 'ARM') { 'arm64' } else { 'x64' }
}

# Unix 에서는 gh-env.mjs 와 같이 새 설정 폴더 0700, 새로 쓰거나 옮겨 온 설정 파일 0600 으로 만든다.
# Windows 는 gh-env.mjs 처럼 권한을 따로 바꾸지 않고 상속 ACL(사용자 프로필 폴더)을 그대로 쓴다.
# SetUnixFileMode 는 PowerShell 7.3(.NET 7) 부터 있어서 그 전 버전은 chmod 로 맞춘다.
function Set-OwnerOnly([string]$path, [string]$octal) {
  if (-not $OnUnix) { return }
  if ([System.IO.File].GetMethods() | Where-Object { $_.Name -eq 'SetUnixFileMode' }) {
    $mode = if ($octal -eq '700') { 'UserRead, UserWrite, UserExecute' } else { 'UserRead, UserWrite' }
    [System.IO.File]::SetUnixFileMode($path, [System.IO.UnixFileMode]$mode)
  }
  else { & chmod $octal $path }
}

function New-SettingsDir {
  if (Test-Path $SettingsDir) { return }
  New-Item -ItemType Directory -Force -Path $SettingsDir | Out-Null
  Set-OwnerOnly $SettingsDir '700'
}

$Terminal = if ($env:WT_SESSION) { 'windows-terminal' }
elseif ($env:TERM_PROGRAM) { $env:TERM_PROGRAM.ToLower() }
elseif ($PSVersionTable.PSEdition -eq 'Core') { 'pwsh' }
else { 'powershell' }

$Downloader = if (Test-Cmd 'curl.exe') { 'curl' } elseif (Test-Cmd 'wget.exe') { 'wget' } else { 'invoke-webrequest' }

$Managers = @('winget', 'scoop', 'choco') | Where-Object { Test-Cmd $_ }

$GhInstalled = 0
$GhVersion = $null
$GhAuthenticated = 0
$GhAttachInstalled = 0
if (Test-Cmd 'gh') {
  $GhInstalled = 1
  $GhVersion = ((gh --version 2>$null) | Select-Object -First 1) -replace '^gh version (\S+).*$', '$1'
  gh auth status *> $null
  if ($LASTEXITCODE -eq 0) { $GhAuthenticated = 1 }
  $attachList = (gh extension list 2>$null) -join "`n"
  if ($attachList -match 'sudosubin/gh-attach') { $GhAttachInstalled = 1 }
}
# 존재 여부만 본다. 값은 절대 출력·저장하지 않는다 — 헤드리스 서버용 대안 인증 경로다.
$GhAttachSessionTokenSet = if ($env:GH_ATTACH_SESSION_TOKEN) { 1 } else { 0 }

# tmp 를 SettingsPath 로 옮긴다. 이미 있으면 실패한다(확인과 생성이 한 번에 일어난다). 실패하면 tmp 를 지운다.
# 'moved', 'exists', 또는 그 밖의 실패 사유(권한·공유 위반 등)를 돌려준다.
function Move-IfAbsent([string]$tmpPath) {
  try {
    [System.IO.File]::Move($tmpPath, $SettingsPath)
    return 'moved'
  }
  catch {
    $reason = $_.Exception.GetBaseException().Message
    Remove-Item -Force -ErrorAction SilentlyContinue -Path $tmpPath
    if (Test-Path $SettingsPath) { return 'exists' }
    return $reason
  }
}

function Move-LegacySettings {
  if ((-not (Test-Path $SettingsPath)) -and (Test-Path $LegacySettingsPath)) {
    New-SettingsDir
    $tmpPath = Join-Path $SettingsDir ".settings.json.$PID.tmp"
    try {
      Copy-Item -Path $LegacySettingsPath -Destination $tmpPath -ErrorAction Stop
      Set-OwnerOnly $tmpPath '600'
      $moved = Move-IfAbsent $tmpPath
    }
    catch {
      Remove-Item -Force -ErrorAction SilentlyContinue -Path $tmpPath
      $moved = $_.Exception.Message
    }
    if ($moved -eq 'moved') {
      Write-Output "! 설정을 $LegacySettingsPath 에서 $SettingsPath 로 옮겼다. 구 파일은 그대로 둔다."
    }
    elseif ($moved -ne 'exists') {
      Write-Output "! 설정을 $LegacySettingsPath 에서 $SettingsPath 로 옮기지 못했다: $moved"
    }
  }
}

# JSON 병합 없이 통째로 쓰므로 파일이 없을 때만 만든다. 있는 파일을 덮으면
# issue-* 가 쓴 worktree·provider·merge 설정이 사라진다.
function Write-Settings {
  Move-LegacySettings
  if (Test-Path $SettingsPath) {
    Write-Output "! node/python 이 없어 기존 설정에 병합할 수 없다. 파일은 그대로 두었다: $SettingsPath"
    return
  }
  New-SettingsDir
  $settings = [ordered]@{
    version         = 1
    platform        = [ordered]@{ os = $OsName; distro = $Distro; family = $Family; arch = $Arch }
    runtime         = 'ps1'
    terminals       = @($Terminal)
    downloaders     = @($Downloader)
    packageManagers = @($Managers)
    gh              = [ordered]@{
      installed       = [bool]$GhInstalled
      version         = $GhVersion
      authenticated   = [bool]$GhAuthenticated
      account         = $null
      attachExtension = [bool]$GhAttachInstalled
    }
    updatedAt       = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
  }
  $tmpPath = Join-Path $SettingsDir ".settings.json.$PID.tmp"
  try {
    $settings | ConvertTo-Json -Depth 5 | Set-Content -Path $tmpPath -Encoding UTF8 -ErrorAction Stop
    Set-OwnerOnly $tmpPath '600'
    $moved = Move-IfAbsent $tmpPath
  }
  catch {
    Remove-Item -Force -ErrorAction SilentlyContinue -Path $tmpPath
    $moved = $_.Exception.Message
  }
  if ($moved -eq 'exists') {
    Write-Output "! node/python 이 없어 기존 설정에 병합할 수 없다. 파일은 그대로 두었다: $SettingsPath"
    return
  }
  if ($moved -ne 'moved') {
    Write-Output "! 설정 파일을 만들지 못했다: $SettingsPath ($moved)"
    return
  }
  Write-Output "! node/python 이 없어 폴백으로 기록했다. 배열 순서 편집은 파일을 직접 고쳐라: $SettingsPath"
}

function Write-Plan {
  Write-Output "  대상: $Family / $Arch / 다운로더 $Downloader"
  Write-Output ''
  if ($OsName -ne 'windows') {
    Write-Output '  1. [guide] node 나 python3 를 설치한 뒤 gh-env 를 다시 실행하면 이 OS 의 설치 계획을 낸다'
    Write-Output '     → 지금 설치하려면 https://github.com/cli/cli#installation 을 따른다'
  }
  elseif ($Managers -contains 'winget') {
    Write-Output '  1. [auto] winget install --id GitHub.cli --source winget'
  }
  elseif ($Managers -contains 'scoop') {
    Write-Output '  1. [auto] scoop install gh'
  }
  elseif ($Managers -contains 'choco') {
    Write-Output '  1. [user] choco install gh -y      # 관리자 PowerShell 필요'
  }
  else {
    Write-Output '  1. [guide] winget install --id GitHub.cli --source winget'
    Write-Output '     → winget 이 없으면 https://github.com/cli/cli/releases 에서 .msi 를 받아 설치'
  }
  Write-Output ''
}

function Write-Login {
  if ($GhAuthenticated -eq 1) {
    Write-Output '✓ 이미 로그인되어 있다.'
  }
  elseif ($env:GH_TOKEN -or $env:GITHUB_TOKEN) {
    Write-Output '환경변수 토큰이 있다. 확인: gh auth status'
  }
  else {
    Write-Output '! gh auth login --hostname github.com --git-protocol https --web'
  }
}

switch ($Mode) {
  'detect' {
    Write-Output "  OS        : $OsName$(if ($Distro) { " ($Distro)" }) / $Arch"
    Write-Output "  터미널     : $Terminal"
    Write-Output "  다운로더   : $Downloader"
    Write-Output "  패키지관리 : $(if ($Managers) { $Managers -join ', ' } else { '(없음)' })"
    Write-Output ''
    Write-Settings
    Write-Output ''
  }
  'status' {
    Write-Output "  gh        : $(if ($GhInstalled -eq 1) { "설치됨 ($GhVersion)" } else { '없음' })"
    Write-Output "  로그인     : $(if ($GhAuthenticated -eq 1) { '됨' } else { '안 됨' })"
    Write-Output "  gh-attach  : $(if ($GhAttachInstalled -eq 1) { '설치됨' } else { '없음 (private 저장소 이미지 자동 업로드용)' })"
    Write-Output "  세션 토큰  : $(if ($GhAttachSessionTokenSet -eq 1) { 'GH_ATTACH_SESSION_TOKEN 설정됨 (헤드리스 업로드용)' } else { '없음 (브라우저 쿠키로 대체 시도)' })"
    Write-Output ''
    Write-Settings
    Write-Output ''
  }
  'plan' { Write-Plan }
  'login' { Write-Login; Write-Output '' }
  'install' {
    Write-Output '폴백에서는 자동 설치를 하지 않는다. 아래 명령을 직접 실행하라.'
    Write-Output ''
    Write-Plan
    if ($GhInstalled -eq 1 -and $GhAttachInstalled -ne 1) {
      Write-Output '  추가. [auto] gh extension install sudosubin/gh-attach   # private 저장소 이미지 자동 업로드용'
      Write-Output ''
    }
  }
  'config' {
    Write-Output "폴백에서는 설정 편집을 지원하지 않는다. 파일을 직접 고쳐라: $SettingsPath"
    Write-Output ''
  }
  default {
    [Console]::Error.WriteLine("✗ 알 수 없는 명령: $Mode (detect|status|plan|install|login|config)")
    exit 2
  }
}

Write-Output 'RUNTIME=ps1'
Write-Output "OS=$OsName"
Write-Output "FAMILY=$Family"
Write-Output "TERMINAL=$Terminal"
Write-Output "DOWNLOADER=$Downloader"
Write-Output "GH_INSTALLED=$GhInstalled"
Write-Output "GH_AUTHENTICATED=$GhAuthenticated"
Write-Output "GH_ATTACH_INSTALLED=$GhAttachInstalled"
Write-Output "GH_ATTACH_SESSION_TOKEN_SET=$GhAttachSessionTokenSet"
Write-Output "SETTINGS_PATH=$SettingsPath"
