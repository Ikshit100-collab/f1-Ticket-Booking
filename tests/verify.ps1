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

# 1. Frames & assets preserved + valid JPEG headers
$frames = Get-ChildItem -LiteralPath (Join-Path $root 'frames') -Filter 'ezgif-frame-*.jpg' -File
Check 'All 156 animation frames present' ($frames.Count -eq 156) "(count=$($frames.Count))"

$corruptMedia = 0
foreach ($m in @(Get-ChildItem -LiteralPath (Join-Path $root 'frames') -File) + @(Get-ChildItem -LiteralPath (Join-Path $root 'assets') -File)) {
    $b = [System.IO.File]::ReadAllBytes($m.FullName)
    if ($b.Length -lt 100 -or $b[0] -ne 0xFF -or $b[1] -ne 0xD8) { $corruptMedia++ }
}
Check 'All frames & assets are valid JPEGs' ($corruptMedia -eq 0) "(corrupt=$corruptMedia)"

# 2. Zero null-byte corruption check on text files
$textFiles = Get-ChildItem -LiteralPath $root -Recurse -File |
    Where-Object {
        $_.FullName -notmatch '\\\.git\\' -and
        $_.FullName -notmatch '\\node_modules\\' -and
        $_.FullName -notmatch '\\frames\\' -and
        $_.Extension -match '\.(html|css|js|json|sql|md|ps1|bat|example)$'
    }
$nullCorrupt = 0
foreach ($tf in $textFiles) {
    $bytes = [System.IO.File]::ReadAllBytes($tf.FullName)
    if (($bytes | Where-Object { $_ -eq 0 }).Count -gt 0) {
        Write-Host "  [CORRUPT] $($tf.FullName)" -ForegroundColor Red
        $nullCorrupt++
    }
}
Check 'No null-byte corruption in source files' ($nullCorrupt -eq 0) "(corrupt=$nullCorrupt)"

# 3. JSON config validity
foreach ($jf in @('vercel.json', 'package.json')) {
    try {
        Get-Content -Raw (Join-Path $root $jf) | ConvertFrom-Json | Out-Null
        Check "Valid JSON: $jf" $true
    } catch {
        Check "Valid JSON: $jf" $false $_.Exception.Message
    }
}

# 4. Delimiter balance check across all JS modules & serverless API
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

# 5. Security & anti-fake checks (FIXED: no -Include with -LiteralPath bug!)
$rootFe = Get-ChildItem -LiteralPath $root -File | Where-Object { $_.Extension -in @('.html', '.js') }
$srcFe = Get-ChildItem -LiteralPath (Join-Path $root 'src') -Recurse -Filter '*.js' -File
$feFiles = @($rootFe) + @($srcFe)
foreach ($f in $feFiles) {
    $txt = Get-Content -Raw $f.FullName
    $rel = $f.FullName.Replace("$root\", '')
    Check "No service_role/secret leak: $rel" ($txt -notmatch 'sb_secret_|rzp_live_[A-Za-z0-9]{10,}|Formula1!2026')
    if ($f.Name -ne 'mercedes_amg_petronas_f1_desktop.html') {
        Check "No misleading official/demo text: $rel" ($txt -notmatch 'CONFIRMED // OFFICIAL ENTRY|OFFICIAL DIGITAL PASS|DEMO CHECKOUT')
    }
}

$apiFiles = Get-ChildItem -LiteralPath (Join-Path $root 'api') -Recurse -Filter '*.js' -File
foreach ($f in $apiFiles) {
    $txt = Get-Content -Raw $f.FullName
    $rel = $f.FullName.Replace("$root\", '')
    Check "No hardcoded fallback secret or demo pw in API: $rel" ($txt -notmatch 'f1-demo-secret|Formula1!2026|/tmp/f1-ticket-booking-db')
}

# 6. Migration 003 critical regression checks
$mig3Path = Join-Path $root 'supabase\migrations\003_bugfixes_and_hardening.sql'
Check 'Migration 003 exists' (Test-Path -LiteralPath $mig3Path)
if (Test-Path -LiteralPath $mig3Path) {
    $m3 = Get-Content -Raw $mig3Path
    Check 'Migration 003 defines ticket_secrets vault' ($m3 -match 'create table if not exists public\.ticket_secrets')
    Check 'Migration 003 fixes payments upsert on provider_order_id' ($m3 -match 'where provider_order_id = p_provider_order_id')
    Check 'Migration 003 defines get_race_seat_availability RPC' ($m3 -match 'function public\.get_race_seat_availability')
    Check 'Migration 003 defines complete_refund RPC' ($m3 -match 'function public\.complete_refund')
    Check 'Migration 003 checks seat collisions' ($m3 -match 'SEAT_COLLISION')
    Check 'Migration 003 revokes confirm_paid_booking from clients' ($m3 -match 'revoke all on function public\.confirm_paid_booking.*from public, anon, authenticated')
}

# 7. Required API routes present
foreach ($ep in @(
    'api\health.js',
    'api\index.js',
    'api\_lib\supabase.js',
    'api\_lib\email.js',
    'api\payments\create-order.js',
    'api\payments\verify.js',
    'api\webhooks\razorpay.js',
    'api\tickets\verify.js',
    'api\tickets\pass.js',
    'api\admin\refund.js',
    'api\races\live-timing.js',
    'api\races\calendar-sync.js'
)) {
    Check "API route exists: $ep" (Test-Path -LiteralPath (Join-Path $root $ep))
}

# 8. Check CSP allows qrcode-generator CDN & Razorpay
$vercel = Get-Content -Raw (Join-Path $root 'vercel.json')
Check 'CSP allows jsDelivr & Razorpay' (($vercel -match 'cdn\.jsdelivr\.net') -and ($vercel -match 'checkout\.razorpay\.com'))

# 9. Live localhost server checks (if running)
try {
    $h = Invoke-WebRequest -Uri "$BaseUrl/api/health" -UseBasicParsing -TimeoutSec 5
    Check 'GET /api/health returns 200' ($h.StatusCode -eq 200)
    foreach ($p in @('/', '/styles.css', '/booking.css', '/src/home/homepage-features.css', '/app.js', '/booking.js', '/supabase-config.js', '/src/core/config.js', '/src/utils/format.js', '/src/races/race-detail.js', '/src/dashboard/customer-dashboard.js', '/src/admin/admin-portal.js', '/src/home/homepage-features.js', '/assets/george-russell.jpg', '/assets/kimi-antonelli.jpg', '/frames/ezgif-frame-001.jpg', '/frames/ezgif-frame-156.jpg')) {
        $r = Invoke-WebRequest -Uri "$BaseUrl$p" -Method Head -UseBasicParsing -TimeoutSec 5
        Check "GET $p" ($r.StatusCode -eq 200)
    }
    foreach ($blocked in @('/data/db.json', '/supabase/migrations/002_production_upgrade.sql', '/supabase/migrations/003_bugfixes_and_hardening.sql', '/.env.example', '/server.ps1', '/tests/verify.ps1')) {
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
