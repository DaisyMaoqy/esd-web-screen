# 清理本机开发端口的残留进程（双击启动脚本前调用）
# 原则：只结束能证明属于本仓库的进程 —— 命令行里带本仓库路径的 node/tsx/vite、
#       本仓库启动器开的 ESD-Backend-3000 / ESD-Frontend-5173 窗口，以及这些进程的 cmd 外壳。
#       端口被别的程序占用时只报告，不动手。
param(
  [int[]]$Ports = @(3000, 5173),
  [string]$Root = (Split-Path -Parent $PSScriptRoot)
)

$ErrorActionPreference = 'SilentlyContinue'
$Root = ([string]$Root).TrimEnd('\')

$all = Get-CimInstance Win32_Process
$byId = @{}
foreach ($p in $all) { $byId[[int]$p.ProcessId] = $p }

function Test-Ours([string]$cmd) {
  if ([string]::IsNullOrEmpty($cmd)) { return $false }
  return ($cmd -like "*$Root*") -or ($cmd -like '*esd-web-screen*')
}

# 自己和自己的祖先进程绝不能杀：本脚本自身的命令行里也带 -Root，会误伤
$selfChain = New-Object 'System.Collections.Generic.HashSet[int]'
$cur = $byId[[int]$PID]
while ($cur) {
  [void]$selfChain.Add([int]$cur.ProcessId)
  $cur = $byId[[int]$cur.ParentProcessId]
}

$targets = New-Object 'System.Collections.Generic.HashSet[int]'
$reason = @{}
$foreign = @()

# 1) 命令行指向本仓库的进程（tsx watch / vite / npm 子进程）
#    只认 node / cmd 这类运行时进程：编辑器（notepad、code 等）打开本仓库文件时命令行也含路径，绝不能杀
$killable = @('node.exe', 'cmd.exe')
foreach ($p in $all) {
  $ppid = [int]$p.ProcessId
  if ($selfChain.Contains($ppid)) { continue }
  if ($killable -notcontains $p.Name) { continue }
  if (Test-Ours ([string]$p.CommandLine)) {
    [void]$targets.Add($ppid)
    $reason[$ppid] = "命令行含本仓库路径"
  }
}

# 2) 端口占用者：确认是本项目的才结束
foreach ($port in $Ports) {
  foreach ($c in (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)) {
    $opid = [int]$c.OwningProcess
    if ($targets.Contains($opid)) { continue }
    $proc = $byId[$opid]
    if ($proc -and ($killable -contains $proc.Name) -and (Test-Ours ([string]$proc.CommandLine))) {
      [void]$targets.Add($opid)
      $reason[$opid] = "端口 $port 占用者"
    } else {
      $name = if ($proc) { $proc.Name } else { '未知进程' }
      $foreign += "端口 $port 被非本项目进程占用：PID $opid $name（未结束）"
    }
  }
}

# 3) 补上它们的 cmd 外壳（cmd /k "call npm.cmd run dev"），否则窗口留着看不出已经失效
foreach ($id in @($targets)) {
  $cur = $byId[$id]
  for ($i = 0; $i -lt 5 -and $cur; $i++) {
    $parent = $byId[[int]$cur.ParentProcessId]
    if (-not $parent) { break }
    if ($parent.Name -eq 'cmd.exe' -and ([string]$parent.CommandLine) -like '*npm*run dev*') {
      if (-not $targets.Contains([int]$parent.ProcessId)) {
        [void]$targets.Add([int]$parent.ProcessId)
        $reason[[int]$parent.ProcessId] = '启动器窗口外壳'
      }
    }
    $cur = $parent
  }
}

# 4) 本启动器专属窗口（标题只可能由本仓库脚本设置）：npm 子进程已退出、只剩空窗口的也收掉
foreach ($p in (Get-Process cmd)) {
  if ($p.MainWindowTitle -match '^ESD-(Backend-3000|Frontend-5173)') {
    if (-not $targets.Contains($p.Id)) {
      [void]$targets.Add($p.Id)
      $reason[$p.Id] = "窗口 $($p.MainWindowTitle)"
    }
  }
}

$killed = @()
foreach ($id in $targets) {
  $proc = $byId[$id]
  $label = if ($proc) { "$($proc.Name) PID $id" } else { "PID $id" }
  Stop-Process -Id $id -Force
  $killed += "$label（$($reason[$id])）已结束"
}

if ($killed.Count -gt 0) {
  Write-Output '已清理本项目的残留进程：'
  $killed | ForEach-Object { Write-Output "  $_" }
  Start-Sleep -Milliseconds 800
} else {
  Write-Output '没有本项目的残留进程需要清理'
}
if ($foreign.Count -gt 0) {
  Write-Output '以下占用不属于本项目，脚本不会强杀：'
  $foreign | ForEach-Object { Write-Output "  $_" }
}
exit 0
