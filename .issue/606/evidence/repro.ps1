# usage: pwsh -NoProfile -File repro.ps1 <repo-dir> [runs]
# repro.sh 의 네 가지 전달 방식을 PowerShell 에서 재현한다(#606).
#   pipe          PowerShell 파이프라인으로 native 명령에 문자열을 넘긴다
#   redirect      cmd.exe 의 < 리다이렉트(PowerShell 은 < 를 지원하지 않는다)
#   delayed-pipe  System.Diagnostics.Process 로 띄우고 50ms 뒤에 쓰고 닫는다
#   never-closed  같은 방식으로 쓰고 닫지 않는다. 5초(hook 제한) 안에 안 끝나면 죽이고 other 로 센다
# 분류는 repro.sh 와 같다. never-closed 는 끝난 시간(ms)도 남긴다.
param([Parameter(Mandatory)][string]$Repo, [int]$Runs = 20)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Remove-Item Env:GIT_DIR, Env:GIT_WORK_TREE, Env:GIT_INDEX_FILE -ErrorAction SilentlyContinue
$in = (@{ tool_name = 'Bash'; cwd = $Repo; tool_input = @{ command = 'git status' } } | ConvertTo-Json -Compress)
$f = New-TemporaryFile
[IO.File]::WriteAllText($f.FullName, $in)
$node = (Get-Command node).Source
"# $([Environment]::OSVersion.VersionString) pwsh $($PSVersionTable.PSVersion) node $(& node --version) commit $(git -C $Repo rev-parse HEAD)"

function Invoke-Proc($hook, [int]$delayMs, [bool]$close) {
  $psi = [Diagnostics.ProcessStartInfo]::new($node)
  $psi.ArgumentList.Add($hook)
  $psi.RedirectStandardInput = $true; $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
  $psi.UseShellExecute = $false
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $p = [Diagnostics.Process]::Start($psi)
  $o = $p.StandardOutput.ReadToEndAsync(); $e = $p.StandardError.ReadToEndAsync()
  if ($delayMs) { Start-Sleep -Milliseconds $delayMs }
  $p.StandardInput.Write($in); $p.StandardInput.Flush()
  if ($close) { $p.StandardInput.Close() }
  $done = $p.WaitForExit(5000)
  if (-not $done) { $p.Kill($true); $p.WaitForExit() }
  $ms = $sw.ElapsedMilliseconds
  if (-not $close) { try { $p.StandardInput.Close() } catch {} }
  [pscustomobject]@{ rc = $(if ($done) { $p.ExitCode } else { 'killed' }); out = ($o.Result + $e.Result).Trim(); ms = $ms }
}

foreach ($hook in 'start-gate', 'issue-create') {
  $path = Join-Path $Repo "hooks/$hook.mjs"
  foreach ($mode in 'pipe', 'redirect', 'delayed-pipe', 'never-closed') {
    $n = if ($mode -eq 'never-closed') { 3 } else { $Runs }
    $ok = 0; $deny = 0; $fail = 0; $other = 0; $last = ''; $times = @()
    for ($i = 0; $i -lt $n; $i++) {
      switch ($mode) {
        'pipe' { $out = ($in | & $node $path 2>&1 | Out-String).Trim(); $rc = $LASTEXITCODE }
        'redirect' { $out = (& cmd.exe /d /c "`"$node`" `"$path`" < `"$($f.FullName)`" 2>&1" | Out-String).Trim(); $rc = $LASTEXITCODE }
        'delayed-pipe' { $r = Invoke-Proc $path 50 $true; $out = $r.out; $rc = $r.rc }
        'never-closed' { $r = Invoke-Proc $path 0 $false; $out = $r.out; $rc = $r.rc; $times += $r.ms }
      }
      if ("$rc" -ne '0') { $other++; $last = "rc=$rc" }
      elseif ($out -like '*inspection failed*') { $fail++ }
      elseif ($out -like '*"deny"*') { $deny++ }
      elseif ($out -eq '') { $ok++ }
      else { $other++; $last = "rc=0 out=$out" }
    }
    $extra = if ($times) { " ms=$($times -join ',')" } else { '' }
    if ($last) { $extra += " ($last)" }
    '{0,-13} {1,-13} allow={2}/{3} deny={4} inspection-failed={5} other={6}{7}' -f $hook, $mode, $ok, $n, $deny, $fail, $other, $extra
  }
}
# hook 이 실제로 검사했는지 확인: gh issue create 는 issue-create 가 deny 해야 한다.
$probe = (@{ tool_name = 'Bash'; cwd = $Repo; tool_input = @{ command = 'gh issue create --title t' } } | ConvertTo-Json -Compress)
$out = ($probe | & $node (Join-Path $Repo 'hooks/issue-create.mjs') 2>&1 | Out-String).Trim()
$r = if ($out -like '*"deny"*') { 'deny' } elseif ($out -eq '') { 'allow' } else { 'other' }
'{0,-13} {1,-13} {2} rc={3} (기대: deny)' -f 'issue-create', 'probe-create', $r, $LASTEXITCODE
Remove-Item $f.FullName
