param(
    [string]$BaseUrl = 'http://localhost:8080'
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$failures = 0

function Check([string]$Label, [bool]$Condition, [string]$Detail = '') {
    if ($Condition) {
        Write-Host "[PASS] $Label $Detail" -ForegroundColor Green
    } else {
        Write-Host "[FAIL] $Label $Detail" -ForegroundColor Red
        $script:failures++
    }
}

Write-Host "=== Silver Arrow Verification Suite ===" -ForegroundColor Cyan

# 1. Frames preserved
$frameCount = (Get-ChildItem -LiteralPath (Join-Path $root 'frames') -Filter 'ezgif-frame-*.jpg' -File).Count
Check 'All 156 animation frames present' ($frameCount -eq 156) "(count=$frameCount)"

# 2. JSON config validity
foreach ($jf in @('vercel.json', 'package.json')) {
    try {
        Get-Content -Raw (Join-Path $root $jf) | ConvertFrom-Json | Out-Null
        Check "Valid JSON: $jf" $true
    } catch {
        Check "Valid JSON: $jf" $false $_.Exception.Message
    }
}

# 3. Brace / paren balance check across all JS modules & serverless API
$jsFiles = Get-ChildItem -LiteralPath $root -Recurse -Filter '*.js' -File |
    Where-Object { $_.FullName -notmatch '\\\.git\\' -and $_.FullName -notmatch '\\node_modules\\' }
foreach ($f in $jsFiles) {
    $txt = Get-Content -Raw $f.FullName
    $ob = ([regex]::Matches($txt, '\{')).Count
    $cb = ([regex]::Matches($txt, '\}')).Count
    $op = ([regex]::Matches($txt, '\(')).Count
    $cp = ([regex]::Matches($txt, '\)')).Count
    $rel = $f.FullName.Replace("$root\", '')
    Check "JS delimiter balance: $rel" (($ob -eq $cb) -and ($op -eq $cp)) "{$ob/$cb} ($op/$cp)"
}

# 4. Security & anti-fake checks
$feFiles = @(Get-ChildItem -LiteralPath $root -Include '*.html','*.js' -File) + @(Get-ChildItem -LiteralPath (Join-Path $root 'src') -Recurse -Filter '*.js' -File)
foreach ($f in $feFiles) {
    $txt = Get-Content -Raw $f.FullName
    $rel = $f.FullName.Replace("$root\", '')
    Check "No service_role/secret leak: $rel" ($txt -notmatch 'sb_secret_|rzp_live_[A-Za-z0-9]{10,}|Formula1!2026')
    if ($f.Name -ne 'mercedes_amg_petronas_f1_desktop.html') {
        Check "No misleading OFFICIAL ENTRY / DEMO CHECKOUT text: $rel" ($txt -notmatch 'CONFIRMED // OFFICIAL ENTRY|DEMO CHECKOUT')
    }
}

$apiFiles = Get-ChildItem -LiteralPath (Join-Path $root 'api') -Recurse -Filter '*.js' -File
foreach ($f in $apiFiles) {
    $txt = Get-Content -Raw $f.FullName
    $rel = $f.FullName.Replace("$root\", '')
    Check "No hardcoded fallback secret or demo pw in API: $rel" ($txt -notmatch 'f1-demo-secret|Formula1!2026|/tmp/f1-ticket-booking-db')
}

# 5. Live localhost server checks (if running)
try {
    $h = Invoke-WebRequest -Uri "$BaseUrl/api/health" -UseBasicParsing -TimeoutSec 5
    Check 'GET /api/health returns 200' ($h.StatusCode -eq 200)
    foreach ($p in @('/', '/styles.css', '/booking.css', '/app.js', '/booking.js', '/supabase-config.js', '/src/core/config.js', '/src/utils/format.js', '/src/races/race-detail.js', '/src/dashboard/customer-dashboard.js', '/src/admin/admin-portal.js', '/assets/george-russell.jpg', '/assets/kimi-antonelli.jpg')) {
        $r = Invoke-WebRequest -Uri "$BaseUrl$p" -Method Head -UseBasicParsing -TimeoutSec 5
        Check "GET $p" ($r.StatusCode -eq 200)
    }
    foreach ($blocked in @('/data/db.json', '/supabase/migrations/002_production_upgrade.sql', '/.env.example', '/server.ps1', '/tests/verify.ps1')) {
        try {
            Invoke-WebRequest -Uri "$BaseUrl$blocked" -Method Head -UseBasicParsing -TimeoutSec 5 | Out-Null
            Check "Blocked 403 $blocked" $false 'Unexpected 200'
        } catch {
            $code = if ($_.Exception.Response) { [int]$_.Exception.Response.StatusCode } else { 0 }
            Check "Blocked 403 $blocked" ($code -eq 403) "(got $code)"
        }
    }
    try {
        Invoke-WebRequest -Uri "$BaseUrl/api/index.js" -UseBasicParsing -TimeoutSec 5 | Out-Null
        Check 'Retired /api/index.js returns 410' $false 'Unexpected 200'
    } catch {
        $code = if ($_.Exception.Response) { [int]$_.Exception.Response.StatusCode } else { 0 }
        Check 'Retired /api/index.js returns 410' ($code -eq 410) "(got $code)"
    }
} catch {
    Write-Host "[WARN] Local server at $BaseUrl not reachable for HTTP checks: $($_.Exception.Message)" -ForegroundColor Yellow
}

Write-Host "=== Complete. Failures: $failures ===" -ForegroundColor $(if ($failures -eq 0) { 'Green' } else { 'Red' })
exit $failures
