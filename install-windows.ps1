param([switch]$UseBuildOutput,[switch]$PrintOnly)
$ErrorActionPreference = 'Stop'
$project = $PSScriptRoot
$exe = Join-Path $project 'WebLearningHost/WebLearningHost.exe'
if ($UseBuildOutput) { $exe = Join-Path $project 'dist/WebLearningHost/WebLearningHost.exe' }
if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw '找不到 Windows 本地程序。请先解压发行包，或运行构建脚本。' }
$extension = Join-Path $project 'extension'
$extensionManifest = Get-Content -LiteralPath (Join-Path $extension 'manifest.json') -Raw | ConvertFrom-Json
$bytes = [Convert]::FromBase64String($extensionManifest.key)
$hasher = [Security.Cryptography.SHA256]::Create()
try { $hex = ([BitConverter]::ToString($hasher.ComputeHash($bytes))).Replace('-','').Substring(0,32).ToLowerInvariant() }
finally { $hasher.Dispose() }
$alphabet = 'abcdefghijklmnop'
$extensionId = -join ($hex.ToCharArray() | ForEach-Object {$alphabet[[Convert]::ToInt32([string]$_,16)]})
$manifestDir = Split-Path -Parent $exe
$hostName = 'edu.tsinghua.web_learning_downloader'
$manifestPath = Join-Path $manifestDir ($hostName+'.json')
$body = [ordered]@{name=$hostName;description='Web Learning local file archive';path=$exe;type='stdio';allowed_origins=@("chrome-extension://$extensionId/")}
if ($PrintOnly) { $body | ConvertTo-Json -Depth 4; return }
[IO.File]::WriteAllText($manifestPath,($body | ConvertTo-Json -Depth 4),[Text.UTF8Encoding]::new($false))
$keyPath = "Software\Google\Chrome\NativeMessagingHosts\$hostName"
$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($keyPath)
try { $key.SetValue('',$manifestPath,[Microsoft.Win32.RegistryValueKind]::String) }
finally { $key.Dispose() }
Write-Output "Chrome 扩展目录：$extension"
Write-Output "扩展 ID：$extensionId"
Write-Output "MCP：$exe --mcp"
