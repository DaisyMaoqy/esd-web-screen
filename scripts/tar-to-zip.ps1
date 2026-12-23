# 把 docker save 出来的 .tar 按「内容文件」重新打包成 zip（不是把 tar 塞进 zip）。
# 用法： powershell -NoProfile -ExecutionPolicy Bypass -File scripts\tar-to-zip.ps1 -Tar <x.tar> -Zip <x.zip>
#
# 做法：用系统自带 bsdtar 把 tar 解到临时目录，再把目录里的文件（含子目录）逐个作为 zip 条目写回，
# zip 里就是 manifest.json / repositories / blobs/... 这些原始内容文件，与 tar 内容一一对应。
# tar 本身不动（docker load 只认 tar）。
param(
  [Parameter(Mandatory = $true)][string]$Tar,
  [Parameter(Mandatory = $true)][string]$Zip
)

$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $Tar)) { throw "找不到 tar：$Tar" }

$tarExe = (Get-Command tar.exe -ErrorAction SilentlyContinue)
if (-not $tarExe) { throw "系统没有 tar.exe（Windows 10 1803+ 自带），无法拆包" }

$tmp = Join-Path $env:TEMP ("tar2zip_" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tmp | Out-Null

try {
  & tar.exe -xf $Tar -C $tmp
  if ($LASTEXITCODE -ne 0) { throw "解包失败（tar 退出码 $LASTEXITCODE）：$Tar" }

  $files = Get-ChildItem -LiteralPath $tmp -Recurse -File
  if ($files.Count -eq 0) { throw "tar 里没有文件，不生成 zip：$Tar" }

  if (Test-Path -LiteralPath $Zip) { Remove-Item -LiteralPath $Zip -Force }

  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zipFull = [System.IO.Path]::GetFullPath($Zip)
  $zipDir = [System.IO.Path]::GetDirectoryName($zipFull)
  if (-not (Test-Path -LiteralPath $zipDir)) { New-Item -ItemType Directory -Path $zipDir | Out-Null }
  $archive = [System.IO.Compression.ZipFile]::Open($zipFull, 'Create')
  try {
    foreach ($f in $files) {
      $entryName = $f.FullName.Substring($tmp.Length + 1).Replace('\', '/')
      [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
        $archive, $f.FullName, $entryName, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
    }
  }
  finally {
    $archive.Dispose()
  }

  # 自检：zip 解回来，逐文件与 tar 解出来的内容比对（数量 + 每个文件 SHA256）
  $chk = Join-Path $env:TEMP ("tar2zipchk_" + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $chk | Out-Null
  try {
    [System.IO.Compression.ZipFile]::ExtractToDirectory($Zip, $chk)
    $bad = 0
    foreach ($f in $files) {
      $rel = $f.FullName.Substring($tmp.Length + 1)
      $other = Join-Path $chk $rel
      if (-not (Test-Path -LiteralPath $other)) { Write-Warning "zip 缺条目：$rel"; $bad++ ; continue }
      if ((Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256).Hash -ne
          (Get-FileHash -LiteralPath $other -Algorithm SHA256).Hash) { Write-Warning "内容不一致：$rel"; $bad++ }
    }
    $zipCount = (Get-ChildItem -LiteralPath $chk -Recurse -File).Count
    if ($zipCount -ne $files.Count) { Write-Warning "条目数不一致：zip $zipCount / tar $($files.Count)"; $bad++ }
  }
  finally {
    Remove-Item -LiteralPath $chk -Recurse -Force -ErrorAction SilentlyContinue
  }

  if ($bad -gt 0) { throw "zip 自检失败，$bad 处不一致：$Zip" }

  $z = Get-Item -LiteralPath $Zip
  Write-Output ("OK  {0}  {1:N2} MB  {2} 个内容文件  SHA256 {3}" -f $z.Name,
    ($z.Length / 1MB), $files.Count, (Get-FileHash -LiteralPath $Zip -Algorithm SHA256).Hash)
}
finally {
  Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
}