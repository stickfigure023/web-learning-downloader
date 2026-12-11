param([string]$PythonExe='python',[string]$StoreExtensionId='',[string]$InstallerUrl='')
$ErrorActionPreference = 'Stop'
$project = $PSScriptRoot
$out = Join-Path $project 'dist'
$vendor = Join-Path $project 'build/vendor'
$previous = $env:PYTHONPATH
try {
    if (-not (Test-Path -LiteralPath (Join-Path $vendor 'PyInstaller'))) {
        & $PythonExe -m pip --disable-pip-version-check install --target $vendor -r (Join-Path $project 'requirements-build.txt')
        if ($LASTEXITCODE) { throw '构建依赖安装失败' }
    }
    $env:PYTHONPATH = $vendor
    & $PythonExe -m PyInstaller --noconfirm --onedir --console --name WebLearningHost `
        --exclude-module numpy --exclude-module cryptography --exclude-module PIL --exclude-module IPython `
        --paths $vendor --distpath $out --workpath (Join-Path $project 'build/pyinstaller') `
        --specpath (Join-Path $project 'build') (Join-Path $project 'host.py')
    if ($LASTEXITCODE) { throw 'Windows 本地程序构建失败' }
    $exe = Join-Path $out 'WebLearningHost/WebLearningHost.exe'
    if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw '没有构建产物' }
    $argsForRelease = @((Join-Path $project 'scripts/package_release.py'),"--store-id=$StoreExtensionId","--installer-url=$InstallerUrl")
    & $PythonExe @argsForRelease
    if ($LASTEXITCODE) { throw '构建商店 ZIP 或安装器载荷失败' }
    & $PythonExe -m PyInstaller --noconfirm --onefile --windowed --name WebLearningSetup `
        --add-data "$(Join-Path $project 'build/windows-companion.zip');." `
        --distpath $out --workpath (Join-Path $project 'build/pyinstaller') `
        --specpath (Join-Path $project 'build') (Join-Path $project 'scripts/windows_setup.py')
    if ($LASTEXITCODE) { throw 'Windows 图形安装器构建失败' }
    & $PythonExe (Join-Path $project 'scripts/package_release.py') --windows-bundle
    if ($LASTEXITCODE) { throw 'Windows 试用包构建失败' }
    $package = Join-Path $out 'web-learning-downloader-windows-x64.zip'
    Compress-Archive -LiteralPath @((Join-Path $out 'WebLearningHost'),(Join-Path $project 'extension'),(Join-Path $project 'skills'),(Join-Path $project 'scripts'),(Join-Path $project 'plugin.json'),(Join-Path $project 'mcp_config.json'),(Join-Path $project 'install-windows.ps1'),(Join-Path $project 'uninstall-windows.ps1'),(Join-Path $project 'README.md')) -DestinationPath $package -Force
    $artifacts = @((Join-Path $out 'WebLearning-Windows-x64.zip'),$package,(Join-Path $out 'WebLearningSetup.exe'),(Join-Path $out 'chrome-web-store.zip'))
    foreach ($artifact in $artifacts) {
        $hash = (Get-FileHash -LiteralPath $artifact -Algorithm SHA256).Hash.ToLowerInvariant()
        [IO.File]::WriteAllText(($artifact + '.sha256'),($hash + '  ' + [IO.Path]::GetFileName($artifact) + "`n"),[Text.UTF8Encoding]::new($false))
    }
    Get-Item -LiteralPath $artifacts | Select-Object FullName,Length
} finally {
    $env:PYTHONPATH = $previous
}
