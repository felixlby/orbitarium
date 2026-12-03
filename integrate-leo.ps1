param([string]$Catalog = (Join-Path $PSScriptRoot '../JingDun-KeepTrack/jingdun-dashboard-felix/public/catalog.json'))
$ErrorActionPreference = 'Stop'
Push-Location $PSScriptRoot
try {
    $installed = 'node_modules/satellite.js/package.json'
    $expected = (Get-Content -Raw package.json | ConvertFrom-Json).dependencies.'satellite.js'
    if (-not (Test-Path $installed) -or (Get-Content -Raw $installed | ConvertFrom-Json).version -ne $expected) {
        npm.cmd ci
        if ($LASTEXITCODE) { throw 'npm ci failed' }
    }
    if (-not (Test-Path 'dist/data')) {
        $archive = Join-Path ([IO.Path]::GetTempPath()) ("cislunar-{0}.zip" -f [Guid]::NewGuid())
        try {
            git archive --format=zip "--output=$archive" origin/gh-pages data
            if ($LASTEXITCODE) { throw 'Cannot read published ephemerides from origin/gh-pages' }
            Expand-Archive -LiteralPath $archive -DestinationPath dist
        } finally {
            if (Test-Path -LiteralPath $archive) { Remove-Item -LiteralPath $archive }
        }
    }
    $buildArgs = @('scripts/build_site.mjs')
    if (Test-Path -LiteralPath $Catalog) { $buildArgs += @('--leo-catalog', $Catalog) }
    node @buildArgs
    if ($LASTEXITCODE) { throw 'Viewer build failed' }
} finally { Pop-Location }
