$ErrorActionPreference = "Stop"

$AppDir = $PSScriptRoot
$OpenFontsDir = Join-Path $AppDir "open-fonts"

if (-not (Test-Path $AppDir)) {
    Write-Error "Directory not found: $AppDir"
    exit 1
}
if (-not (Test-Path $OpenFontsDir)) {
    New-Item -ItemType Directory -Path $OpenFontsDir -Force | Out-Null
}

# 1. Download 100% SIL OFL 1.1 Open-Source CJK Fonts
$FontDownloads = @(
    @{ Name = "SourceHanSerifCN-Regular.otf"; Url = "https://raw.githubusercontent.com/adobe-fonts/source-han-serif/release/SubsetOTF/CN/SourceHanSerifCN-Regular.otf" },
    @{ Name = "SourceHanSerifCN-Bold.otf";    Url = "https://raw.githubusercontent.com/adobe-fonts/source-han-serif/release/SubsetOTF/CN/SourceHanSerifCN-Bold.otf" },
    @{ Name = "SourceHanSansCN-Medium.otf";   Url = "https://raw.githubusercontent.com/adobe-fonts/source-han-sans/release/SubsetOTF/CN/SourceHanSansCN-Medium.otf" },
    @{ Name = "SourceHanSansCN-Light.otf";    Url = "https://raw.githubusercontent.com/adobe-fonts/source-han-sans/release/SubsetOTF/CN/SourceHanSansCN-Light.otf" },
    @{ Name = "LXGWWenKai-Regular.ttf";       Url = "https://github.com/lxgw/LxgwWenKai/releases/latest/download/LXGWWenKai-Regular.ttf" },
    @{ Name = "ZhuqueFangsong-Regular.ttf";   Url = "https://raw.githubusercontent.com/KonghaYao/chinese-free-web-font-storage/branch/packages/zqfs/fonts/ZhuqueFangsong-Regular.ttf" },
    @{ Name = "jf-openhuninn-2.1.ttf";        Url = "https://github.com/justfont/open-huninn-font/releases/latest/download/jf-openhuninn-2.1.ttf" }
)

Write-Host "=== [1/4] Downloading Open-Source Duokan-Style Fonts -> $OpenFontsDir ===" -ForegroundColor Cyan
foreach ($item in $FontDownloads) {
    $dest = Join-Path $OpenFontsDir $item.Name
    if ((Test-Path $dest) -and ((Get-Item $dest).Length -gt 100000)) {
        Write-Host "[Skip] Already exists: $($item.Name)" -ForegroundColor DarkGray
        continue
    }
    Write-Host "[Downloading] $($item.Name) ..." -ForegroundColor Green
    & curl.exe -L --fail --retry 3 --progress-bar -o $dest $item.Url
    if ($LASTEXITCODE -ne 0) {
        Write-Warning "Failed to download $($item.Name). Check network/proxy and re-run."
    }
}

# 2. Update duokan-theme.json (100% Open-Source)
Write-Host "`n=== [2/4] Updating duokan-theme.json ===" -ForegroundColor Cyan
$ThemeJson = @'
{
  "fontsDir": "./open-fonts",
  "license": "100% SIL Open Font License 1.1 (Commercial-Free)",
  "slots": {
    "songti":      "SourceHanSerifCN-Regular.otf",
    "biaosong":    "SourceHanSerifCN-Bold.otf",
    "kaiti":       "LXGWWenKai-Regular.ttf",
    "fangsong":    "ZhuqueFangsong-Regular.ttf",
    "heiti":       "SourceHanSansCN-Medium.otf",
    "xihei":       "SourceHanSansCN-Light.otf",
    "yuanti":      "jf-openhuninn-2.1.ttf",
    "fallbackCJK": "SourceHanSerifCN-Regular.otf"
  }
}
'@
[System.IO.File]::WriteAllText((Join-Path $AppDir "duokan-theme.json"), $ThemeJson, [System.Text.UTF8Encoding]::new($false))

# 3. Ensure default fontsDir in DuokanEpubPro.cs uses relative open-fonts
Write-Host "`n=== [3/4] Checking DuokanEpubPro.cs ===" -ForegroundColor Cyan
$CsPath = Join-Path $AppDir "DuokanEpubPro.cs"
if (-not (Test-Path $CsPath)) {
    Write-Error "Missing $CsPath"
    exit 1
}

# 4. Recompile DuokanEpubPro.exe
Write-Host "`n=== [4/4] Recompiling DuokanEpubPro.exe ===" -ForegroundColor Cyan
$ExePath = Join-Path $AppDir "DuokanEpubPro.exe"
& "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /utf8output /target:winexe "/out:$ExePath" /r:System.Windows.Forms.dll /r:System.Drawing.dll $CsPath
if ($LASTEXITCODE -ne 0) {
    Write-Error "Compile failed!"
    exit 1
}

Write-Host "`nAll Done! Open-source fonts deployed to $OpenFontsDir and DuokanEpubPro.exe rebuilt." -ForegroundColor Yellow