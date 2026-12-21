param(
    [int]$Port = 8080,
    [string]$Root = $PSScriptRoot
)

$ErrorActionPreference = 'Stop'

if (-not $Root) { $Root = (Get-Location).Path }
$RootFull = [System.IO.Path]::GetFullPath($Root)
if (-not $RootFull.EndsWith([System.IO.Path]::DirectorySeparatorChar)) {
    $RootFull += [System.IO.Path]::DirectorySeparatorChar
}

$DataDir = [System.IO.Path]::Combine($RootFull, 'data')
$DbPath  = [System.IO.Path]::Combine($DataDir, 'db.json')
if (-not (Test-Path -LiteralPath $DataDir)) {
    New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
}

$SessionCookieName = 'f1_session'
$Pbkdf2Iterations  = 60000

$MimeTypes = @{
    '.html'  = 'text/html; charset=utf-8'
    '.htm'   = 'text/html; charset=utf-8'
    '.css'   = 'text/css; charset=utf-8'
    '.js'    = 'application/javascript; charset=utf-8'
    '.mjs'   = 'application/javascript; charset=utf-8'
    '.json'  = 'application/json; charset=utf-8'
    '.jpg'   = 'image/jpeg'
    '.jpeg'  = 'image/jpeg'
    '.png'   = 'image/png'
    '.webp'  = 'image/webp'
    '.gif'   = 'image/gif'
    '.svg'   = 'image/svg+xml'
    '.ico'   = 'image/x-icon'
    '.woff2' = 'font/woff2'
}

# ─── Crypto & Auth Helpers ──────────────────────────────────────────────────

function New-RandomHex([int]$ByteCount = 32) {
    $bytes = New-Object byte[] $ByteCount
    $rng = [System.Security.Cryptography.RNGCryptoServiceProvider]::Create()
    try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
    return ([System.BitConverter]::ToString($bytes)).Replace('-', '').ToLowerInvariant()
}

function Get-Sha256Hex([string]$Text) {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $hash = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($Text))
        return ([System.BitConverter]::ToString($hash)).Replace('-', '').ToLowerInvariant()
    } finally {
        $sha.Dispose()
    }
}

function Hash-Password([string]$Password) {
    $salt = New-Object byte[] 16
    $rng = [System.Security.Cryptography.RNGCryptoServiceProvider]::Create()
    try { $rng.GetBytes($salt) } finally { $rng.Dispose() }

    $pbkdf2 = New-Object System.Security.Cryptography.Rfc2898DeriveBytes($Password, $salt, $Pbkdf2Iterations)
    try { $hash = $pbkdf2.GetBytes(32) } finally { $pbkdf2.Dispose() }

    return [PSCustomObject]@{
        salt = [Convert]::ToBase64String($salt)
        hash = [Convert]::ToBase64String($hash)
        iter = $Pbkdf2Iterations
    }
}

function Test-Password([string]$Password, [string]$SaltB64, [string]$HashB64, [int]$Iter) {
    if ([string]::IsNullOrEmpty($Password) -or [string]::IsNullOrEmpty($SaltB64) -or [string]::IsNullOrEmpty($HashB64)) {
        return $false
    }
    try {
        $salt = [Convert]::FromBase64String($SaltB64)
        $expected = [Convert]::FromBase64String($HashB64)
        $pbkdf2 = New-Object System.Security.Cryptography.Rfc2898DeriveBytes($Password, $salt, $Iter)
        try { $actual = $pbkdf2.GetBytes($expected.Length) } finally { $pbkdf2.Dispose() }

        if ($actual.Length -ne $expected.Length) { return $false }
        $diff = 0
        for ($i = 0; $i -lt $actual.Length; $i++) {
            $diff = $diff -bor ($actual[$i] -bxor $expected[$i])
        }
        return ($diff -eq 0)
    } catch {
        return $false
    }
}

function New-PublicUser($User) {
    return [PSCustomObject]@{
        id             = $User.id
        name           = $User.name
        email          = $User.email
        phone          = $User.phone
        country        = $User.country
        favoriteDriver = $User.favoriteDriver
        createdAt      = $User.createdAt
    }
}

# ─── Pricing & Seed Data ────────────────────────────────────────────────────

$PassMultipliers = @{
    '3day' = [PSCustomObject]@{ id = '3day'; label = '3-Day Weekend Pass'; factor = 1.00; days = 'Fri – Sun' }
    'sun'  = [PSCustomObject]@{ id = 'sun';  label = 'Race Day (Sunday)';  factor = 0.72; days = 'Sun Only' }
    'sat'  = [PSCustomObject]@{ id = 'sat';  label = 'Qualifying (Saturday)'; factor = 0.45; days = 'Sat Only' }
}

$AddOnCatalog = @{
    'pitwalk' = [PSCustomObject]@{ id = 'pitwalk'; label = 'Pit-Lane Walk Access'; price = 85 }
    'shuttle' = [PSCustomObject]@{ id = 'shuttle'; label = 'Circuit Shuttle Pass'; price = 45 }
    'merch'   = [PSCustomObject]@{ id = 'merch';   label = 'Official Team Cap Bundle'; price = 55 }
}

$PromoCatalog = @{
    'PETRONAS15' = [PSCustomObject]@{ code = 'PETRONAS15'; type = 'percent'; value = 15; minSubtotal = 0;   label = '15% off ticket subtotal' }
    'SILVER10'   = [PSCustomObject]@{ code = 'SILVER10';   type = 'percent'; value = 10; minSubtotal = 0;   label = '10% off ticket subtotal' }
    'W16VIP'     = [PSCustomObject]@{ code = 'W16VIP';     type = 'fixed';   value = 100; minSubtotal = 500; label = '$100 off orders $500+' }
}

function New-TierList([int]$ga, [int]$gs, [int]$plat, [int]$vip, [int]$gaLeft, [int]$gsLeft, [int]$platLeft, [int]$vipLeft) {
    return @(
        [PSCustomObject]@{ id = 'ga';         name = 'General Admission';         price = $ga;   capacity = 120; remaining = $gaLeft;   reserved = $false; prefix = 'GA'; perks = @('Open banking zones', 'Giant trackside screens', 'Fan zone access') }
        [PSCustomObject]@{ id = 'grandstand'; name = 'Trackside Grandstand';      price = $gs;   capacity = 32;  remaining = $gsLeft;   reserved = $true;  prefix = 'GS'; perks = @('Covered reserved seat', 'Start / chicane sightline', 'Dedicated food concourse') }
        [PSCustomObject]@{ id = 'platinum';   name = 'Turn 1 Platinum';           price = $plat; capacity = 32;  remaining = $platLeft; reserved = $true;  prefix = 'T1'; perks = @('Prime overtaking corner', 'Padded seat + shade', 'Fast-track entry gate') }
        [PSCustomObject]@{ id = 'vip';        name = 'Paddock Club VIP';          price = $vip;  capacity = 32;  remaining = $vipLeft;  reserved = $true;  prefix = 'VP'; perks = @('Pit-lane & garage tour', 'Chef hospitality & open bar', 'Above-pit terrace view') }
    )
}

function New-SeedDatabase {
    $demoPw = Hash-Password 'Formula1!2026'
    $demoUserId = 'usr_demo_001'
    $nowIso = [DateTime]::UtcNow.ToString('o')

    $races = @(
        [PSCustomObject]@{
            id = 'aus-2026'; round = 1; dateLabel = '14–16 MAR'; isoDate = '2026-03-15'
            name = 'Australian Grand Prix'; city = 'Melbourne'; country = 'Australia'
            circuit = 'Albert Park Circuit'; length = '5.278 km'; laps = 58; region = 'asia-pacific'
            tiers = (New-TierList 189 415 695 2890 64 24 19 8)
            bookedSeats = [PSCustomObject]@{ grandstand = @('GS-A02','GS-A03','GS-B05'); platinum = @('T1-A01','T1-A02','T1-B06'); vip = @('VP-A04','VP-A05') }
        },
        [PSCustomObject]@{
            id = 'jpn-2026'; round = 3; dateLabel = '04–06 APR'; isoDate = '2026-04-05'
            name = 'Japanese Grand Prix'; city = 'Suzuka'; country = 'Japan'
            circuit = 'Suzuka International Course'; length = '5.807 km'; laps = 53; region = 'asia-pacific'
            tiers = (New-TierList 165 390 660 2750 48 18 14 6)
            bookedSeats = [PSCustomObject]@{ grandstand = @('GS-B01','GS-B02','GS-C04'); platinum = @('T1-A03','T1-A04','T1-C05'); vip = @('VP-B02','VP-B03') }
        },
        [PSCustomObject]@{
            id = 'mia-2026'; round = 6; dateLabel = '01–03 MAY'; isoDate = '2026-05-03'
            name = 'Miami Grand Prix'; city = 'Miami'; country = 'United States'
            circuit = 'Miami International Autodrome'; length = '5.412 km'; laps = 57; region = 'americas'
            tiers = (New-TierList 295 620 980 3950 38 15 10 4)
            bookedSeats = [PSCustomObject]@{ grandstand = @('GS-A01','GS-A06','GS-C03'); platinum = @('T1-A05','T1-A06','T1-B02'); vip = @('VP-A01','VP-A02','VP-B06') }
        },
        [PSCustomObject]@{
            id = 'mon-2026'; round = 8; dateLabel = '23–25 MAY'; isoDate = '2026-05-24'
            name = 'Monaco Grand Prix'; city = 'Monte Carlo'; country = 'Monaco'
            circuit = 'Circuit de Monaco'; length = '3.337 km'; laps = 78; region = 'europe'
            tiers = (New-TierList 340 890 1490 5490 14 8 6 2)
            bookedSeats = [PSCustomObject]@{ grandstand = @('GS-A03','GS-A04','GS-B07','GS-D02'); platinum = @('T1-A01','T1-A02','T1-A03','T1-C06'); vip = @('VP-A03','VP-A04','VP-B01') }
        },
        [PSCustomObject]@{
            id = 'gbr-2026'; round = 12; dateLabel = '04–06 JUL'; isoDate = '2026-07-05'
            name = 'British Grand Prix'; city = 'Silverstone'; country = 'United Kingdom'
            circuit = 'Silverstone Circuit'; length = '5.891 km'; laps = 52; region = 'europe'
            tiers = (New-TierList 245 540 895 3490 42 20 12 7)
            bookedSeats = [PSCustomObject]@{ grandstand = @('GS-B03','GS-B04'); platinum = @('T1-B04','T1-B05','T1-A07'); vip = @('VP-C04') }
        },
        [PSCustomObject]@{
            id = 'ita-2026'; round = 16; dateLabel = '05–07 SEP'; isoDate = '2026-09-06'
            name = 'Italian Grand Prix'; city = 'Monza'; country = 'Italy'
            circuit = 'Autodromo Nazionale Monza'; length = '5.793 km'; laps = 53; region = 'europe'
            tiers = (New-TierList 155 375 645 2690 58 22 15 9)
            bookedSeats = [PSCustomObject]@{ grandstand = @('GS-A05','GS-C01'); platinum = @('T1-A04','T1-D06'); vip = @('VP-A06') }
        },
        [PSCustomObject]@{
            id = 'sgp-2026'; round = 18; dateLabel = '03–05 OCT'; isoDate = '2026-10-04'
            name = 'Singapore Grand Prix'; city = 'Marina Bay'; country = 'Singapore'
            circuit = 'Marina Bay Street Circuit'; length = '4.940 km'; laps = 62; region = 'asia-pacific'
            tiers = (New-TierList 225 560 920 3850 32 14 11 5)
            bookedSeats = [PSCustomObject]@{ grandstand = @('GS-A07','GS-B06'); platinum = @('T1-B01','T1-B02','T1-C03'); vip = @('VP-B05','VP-C02') }
        },
        [PSCustomObject]@{
            id = 'usa-2026'; round = 20; dateLabel = '23–25 OCT'; isoDate = '2026-10-25'
            name = 'United States Grand Prix'; city = 'Austin'; country = 'United States'
            circuit = 'Circuit of The Americas'; length = '5.513 km'; laps = 56; region = 'americas'
            tiers = (New-TierList 215 480 790 3290 50 21 16 7)
            bookedSeats = [PSCustomObject]@{ grandstand = @('GS-C05','GS-C06'); platinum = @('T1-A02','T1-D04'); vip = @('VP-D01') }
        },
        [PSCustomObject]@{
            id = 'uae-2026'; round = 24; dateLabel = '04–06 DEC'; isoDate = '2026-12-06'
            name = 'Abu Dhabi Grand Prix'; city = 'Yas Island'; country = 'UAE'
            circuit = 'Yas Marina Circuit'; length = '5.281 km'; laps = 58; region = 'asia-pacific'
            tiers = (New-TierList 265 610 1050 4290 27 12 9 4)
            bookedSeats = [PSCustomObject]@{ grandstand = @('GS-D03','GS-D04'); platinum = @('T1-A06','T1-B07','T1-C01'); vip = @('VP-A02','VP-C06') }
        }
    )

    $demoUser = [PSCustomObject]@{
        id             = $demoUserId
        name           = 'Alex Mercer'
        email          = 'fan@silverarrow.f1'
        phone          = '+44 7700 900123'
        country        = 'United Kingdom'
        favoriteDriver = 'George Russell #63'
        passwordSalt   = $demoPw.salt
        passwordHash   = $demoPw.hash
        passwordIter   = $demoPw.iter
        createdAt      = $nowIso
    }

    $demoBooking = [PSCustomObject]@{
        id          = 'bkg_demo_001'
        reference   = 'F1-2026-DEMO01'
        userId      = $demoUserId
        raceId      = 'gbr-2026'
        raceName    = 'British Grand Prix'
        circuit     = 'Silverstone Circuit'
        city        = 'Silverstone'
        dateLabel   = '04–06 JUL 2026'
        tierId      = 'platinum'
        tierName    = 'Turn 1 Platinum'
        passId      = '3day'
        passLabel   = '3-Day Weekend Pass'
        quantity    = 2
        seats       = @('T1-B04', 'T1-B05')
        addOns      = @([PSCustomObject]@{ id = 'pitwalk'; label = 'Pit-Lane Walk Access'; price = 85 })
        promoCode   = 'SILVER10'
        subtotal    = 1960
        discount    = 179
        serviceFee  = 89
        total       = 1870
        holderName  = 'Alex Mercer'
        holderEmail = 'fan@silverarrow.f1'
        holderPhone = '+44 7700 900123'
        payment     = [PSCustomObject]@{ method = 'card'; brand = 'Visa'; last4 = '4242' }
        status      = 'CONFIRMED'
        createdAt   = $nowIso
    }

    return [PSCustomObject]@{
        users       = @($demoUser)
        sessions    = @()
        resetTokens = @()
        races       = $races
        bookings    = @($demoBooking)
    }
}

function Load-Database {
    if (-not (Test-Path -LiteralPath $DbPath)) {
        $seed = New-SeedDatabase
        Save-Database $seed
        return $seed
    }
    $raw = [System.IO.File]::ReadAllText($DbPath, [System.Text.Encoding]::UTF8)
    $db = $raw | ConvertFrom-Json
    # Ensure array properties remain arrays even when empty
    if ($null -eq $db.users)       { $db | Add-Member -NotePropertyName users       -NotePropertyValue @() -Force }
    if ($null -eq $db.sessions)    { $db | Add-Member -NotePropertyName sessions    -NotePropertyValue @() -Force }
    if ($null -eq $db.resetTokens) { $db | Add-Member -NotePropertyName resetTokens -NotePropertyValue @() -Force }
    if ($null -eq $db.races)       { $db | Add-Member -NotePropertyName races       -NotePropertyValue @() -Force }
    if ($null -eq $db.bookings)    { $db | Add-Member -NotePropertyName bookings    -NotePropertyValue @() -Force }
    return $db
}

function Save-Database($Db) {
    $tmp = "$DbPath.tmp"
    $json = $Db | ConvertTo-Json -Depth 12
    [System.IO.File]::WriteAllText($tmp, $json, [System.Text.Encoding]::UTF8)
    Move-Item -LiteralPath $tmp -Destination $DbPath -Force
}

$Db = Load-Database

# ─── HTTP Response & Parsing Helpers ────────────────────────────────────────

function Send-Json($Response, [int]$StatusCode, $Payload) {
    $json = $Payload | ConvertTo-Json -Depth 10 -Compress
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
    $Response.StatusCode = $StatusCode
    $Response.ContentType = 'application/json; charset=utf-8'
    $Response.Headers['Cache-Control'] = 'no-store'
    $Response.ContentLength64 = $bytes.Length
    $Response.OutputStream.Write($bytes, 0, $bytes.Length)
}

function Read-JsonBody($Request) {
    if (-not $Request.HasEntityBody) { return $null }
    $reader = New-Object System.IO.StreamReader($Request.InputStream, [System.Text.Encoding]::UTF8)
    try {
        $text = $reader.ReadToEnd()
        if ([string]::IsNullOrWhiteSpace($text)) { return $null }
        return ($text | ConvertFrom-Json)
    } catch {
        return $null
    } finally {
        $reader.Dispose()
    }
}

function Set-SessionCookie($Response, [string]$Token, [int]$MaxAgeSeconds) {
    $Response.AppendHeader('Set-Cookie', "$SessionCookieName=$Token; Path=/; HttpOnly; SameSite=Lax; Max-Age=$MaxAgeSeconds")
}

function Clear-SessionCookie($Response) {
    $Response.AppendHeader('Set-Cookie', "$SessionCookieName=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0")
}

function Get-CookieValue($Request, [string]$Name) {
    $cookieHeader = $Request.Headers['Cookie']
    if ([string]::IsNullOrEmpty($cookieHeader)) { return $null }
    foreach ($part in $cookieHeader.Split(';')) {
        $trimmed = $part.Trim()
        if ($trimmed.StartsWith("$Name=", [System.StringComparison]::Ordinal)) {
            return $trimmed.Substring($Name.Length + 1)
        }
    }
    return $null
}

function Get-AuthenticatedSession($Request, $Db) {
    $rawToken = Get-CookieValue $Request $SessionCookieName
    if ([string]::IsNullOrWhiteSpace($rawToken)) { return $null }

    $tokenHash = Get-Sha256Hex $rawToken
    $now = [DateTime]::UtcNow

    $validSessions = @($Db.sessions | Where-Object {
        try { [DateTime]::Parse($_.expiresAt).ToUniversalTime() -gt $now } catch { $false }
    })
    if ($validSessions.Count -ne @($Db.sessions).Count) {
        $Db.sessions = $validSessions
        Save-Database $Db
    }

    $session = @($Db.sessions | Where-Object { $_.tokenHash -eq $tokenHash }) | Select-Object -First 1
    if ($null -eq $session) { return $null }

    $user = @($Db.users | Where-Object { $_.id -eq $session.userId }) | Select-Object -First 1
    if ($null -eq $user) { return $null }

    return [PSCustomObject]@{ session = $session; user = $user; tokenHash = $tokenHash }
}

function Get-TierSeats($Race, [string]$TierId) {
    if ($null -eq $Race.bookedSeats) { return @() }
    $prop = $Race.bookedSeats.PSObject.Properties[$TierId]
    if ($null -eq $prop -or $null -eq $prop.Value) { return @() }
    return @($prop.Value)
}

function Set-TierSeats($Race, [string]$TierId, $Seats) {
    $arr = @($Seats)
    if ($null -eq $Race.bookedSeats) {
        $Race | Add-Member -NotePropertyName bookedSeats -NotePropertyValue ([PSCustomObject]@{}) -Force
    }
    $Race.bookedSeats | Add-Member -NotePropertyName $TierId -NotePropertyValue $arr -Force
}

function Get-AvailableCount($Tier, $Race) {
    if ($Tier.reserved) {
        $booked = @(Get-TierSeats $Race $Tier.id)
        return [Math]::Max(0, 32 - $booked.Count)
    }
    return [Math]::Max(0, [int]$Tier.remaining)
}

function Format-RaceSummary($Race) {
    $tiers = @()
    $totalAvail = 0
    $minPrice = [int]::MaxValue
    foreach ($t in @($Race.tiers)) {
        $avail = Get-AvailableCount $t $Race
        $totalAvail += $avail
        if ([int]$t.price -lt $minPrice) { $minPrice = [int]$t.price }
        $tiers += [PSCustomObject]@{
            id        = $t.id
            name      = $t.name
            price     = [int]$t.price
            capacity  = if ($t.reserved) { 32 } else { [int]$t.capacity }
            remaining = $avail
            reserved  = [bool]$t.reserved
            prefix    = $t.prefix
            perks     = @($t.perks)
        }
    }
    $status = if ($totalAvail -eq 0) { 'SOLD OUT' }
              elseif ($totalAvail -le 35) { 'LIMITED' }
              elseif ($totalAvail -le 65) { 'FAST SELLING' }
              else { 'AVAILABLE' }

    return [PSCustomObject]@{
        id             = $Race.id
        round          = [int]$Race.round
        dateLabel      = $Race.dateLabel
        isoDate        = $Race.isoDate
        name           = $Race.name
        city           = $Race.city
        country        = $Race.country
        circuit        = $Race.circuit
        length         = $Race.length
        laps           = [int]$Race.laps
        region         = $Race.region
        fromPrice      = $minPrice
        totalAvailable = $totalAvail
        status         = $status
        tiers          = $tiers
    }
}

function Calculate-Order($Tier, [string]$PassId, [int]$Qty, $AddOnIds, [string]$PromoCode) {
    $pass = if ($PassMultipliers.ContainsKey($PassId)) { $PassMultipliers[$PassId] } else { $PassMultipliers['3day'] }
    $unitPrice = [Math]::Round([int]$Tier.price * $pass.factor)
    $ticketSubtotal = $unitPrice * $Qty

    $selectedAddOns = @()
    $addOnTotal = 0
    if ($null -ne $AddOnIds) {
        $seen = @{}
        foreach ($aid in @($AddOnIds)) {
            $key = ([string]$aid).Trim().ToLowerInvariant()
            if ($AddOnCatalog.ContainsKey($key) -and -not $seen.ContainsKey($key)) {
                $seen[$key] = $true
                $item = $AddOnCatalog[$key]
                $selectedAddOns += $item
                $addOnTotal += ([int]$item.price * $Qty)
            }
        }
    }

    $subtotal = $ticketSubtotal + $addOnTotal
    $discount = 0
    $appliedPromo = $null
    $promoError = $null

    if (-not [string]::IsNullOrWhiteSpace($PromoCode)) {
        $code = $PromoCode.Trim().ToUpperInvariant()
        if ($PromoCatalog.ContainsKey($code)) {
            $p = $PromoCatalog[$code]
            if ($ticketSubtotal -ge $p.minSubtotal) {
                if ($p.type -eq 'percent') {
                    $discount = [Math]::Round($ticketSubtotal * ($p.value / 100.0))
                } else {
                    $discount = [Math]::Min($ticketSubtotal, [int]$p.value)
                }
                $appliedPromo = $p
            } else {
                $promoError = "Code $code requires a ticket subtotal of at least `$$($p.minSubtotal)."
            }
        } else {
            $promoError = "Promo code '$code' is invalid or expired."
        }
    }

    $afterDiscount = [Math]::Max(0, $subtotal - $discount)
    $serviceFee = [Math]::Round($afterDiscount * 0.05)
    $total = $afterDiscount + $serviceFee

    return [PSCustomObject]@{
        pass           = $pass
        unitPrice      = [int]$unitPrice
        ticketSubtotal = [int]$ticketSubtotal
        addOns         = $selectedAddOns
        addOnTotal     = [int]$addOnTotal
        subtotal       = [int]$subtotal
        discount       = [int]$discount
        serviceFee     = [int]$serviceFee
        total          = [int]$total
        appliedPromo   = $appliedPromo
        promoError     = $promoError
    }
}

# ─── API Router ─────────────────────────────────────────────────────────────

function Handle-Api($Request, $Response, [string]$Path, [string]$Method, $Db) {
    # GET /api/races
    if ($Path -eq '/api/races' -and $Method -eq 'GET') {
        $list = @($Db.races | Sort-Object round | ForEach-Object { Format-RaceSummary $_ })
        $addons = @($AddOnCatalog.Values)
        $passes = @($PassMultipliers['3day'], $PassMultipliers['sun'], $PassMultipliers['sat'])
        Send-Json $Response 200 ([PSCustomObject]@{ races = $list; addOns = $addons; passes = $passes })
        return
    }

    # GET /api/races/{raceId}/seats?tier=platinum
    if ($Path -match '^/api/races/([^/]+)/seats$' -and $Method -eq 'GET') {
        $raceId = $Matches[1]
        $race = @($Db.races | Where-Object { $_.id -eq $raceId }) | Select-Object -First 1
        if ($null -eq $race) { Send-Json $Response 404 @{ error = 'Race not found.' }; return }
        $tierId = $Request.QueryString['tier']
        if ([string]::IsNullOrWhiteSpace($tierId)) { $tierId = 'grandstand' }
        $tier = @($race.tiers | Where-Object { $_.id -eq $tierId }) | Select-Object -First 1
        if ($null -eq $tier) { Send-Json $Response 404 @{ error = 'Ticket tier not found.' }; return }

        $booked = @(Get-TierSeats $race $tierId)
        $rows = @('A', 'B', 'C', 'D')
        $seats = @()
        if ($tier.reserved) {
            foreach ($r in $rows) {
                for ($c = 1; $c -le 8; $c++) {
                    $sid = "$($tier.prefix)-$r$($c.ToString('00'))"
                    $seats += [PSCustomObject]@{
                        id     = $sid
                        row    = $r
                        number = $c
                        booked = ($booked -contains $sid)
                    }
                }
            }
        }
        Send-Json $Response 200 ([PSCustomObject]@{
            raceId    = $raceId
            tierId    = $tierId
            reserved  = [bool]$tier.reserved
            remaining = (Get-AvailableCount $tier $race)
            seats     = $seats
        })
        return
    }

    # POST /api/promo
    if ($Path -eq '/api/promo' -and $Method -eq 'POST') {
        $body = Read-JsonBody $Request
        if ($null -eq $body) { Send-Json $Response 400 @{ error = 'Invalid JSON body.' }; return }
        $race = @($Db.races | Where-Object { $_.id -eq $body.raceId }) | Select-Object -First 1
        if ($null -eq $race) { Send-Json $Response 404 @{ error = 'Race not found.' }; return }
        $tier = @($race.tiers | Where-Object { $_.id -eq $body.tierId }) | Select-Object -First 1
        if ($null -eq $tier) { Send-Json $Response 404 @{ error = 'Tier not found.' }; return }
        $qty = [Math]::Max(1, [Math]::Min(8, [int]$body.quantity))
        $calc = Calculate-Order $tier ([string]$body.passId) $qty $body.addOns ([string]$body.code)
        if ($null -ne $calc.promoError) {
            Send-Json $Response 400 @{ error = $calc.promoError }
            return
        }
        Send-Json $Response 200 ([PSCustomObject]@{
            ok       = $true
            promo    = $calc.appliedPromo
            discount = $calc.discount
            subtotal = $calc.subtotal
            fee      = $calc.serviceFee
            total    = $calc.total
        })
        return
    }

    # POST /api/auth/register
    if ($Path -eq '/api/auth/register' -and $Method -eq 'POST') {
        $body = Read-JsonBody $Request
        if ($null -eq $body) { Send-Json $Response 400 @{ error = 'Invalid JSON body.' }; return }

        $name  = ([string]$body.name).Trim()
        $email = ([string]$body.email).Trim().ToLowerInvariant()
        $pw    = [string]$body.password
        $phone = ([string]$body.phone).Trim()
        $driver = ([string]$body.favoriteDriver).Trim()
        if ([string]::IsNullOrWhiteSpace($driver)) { $driver = 'George Russell #63' }

        if ($name.Length -lt 2) { Send-Json $Response 400 @{ error = 'Please enter your full name.' }; return }
        if ($email -notmatch '^[^@\s]+@[^@\s]+\.[^@\s]+$') { Send-Json $Response 400 @{ error = 'Please enter a valid email address.' }; return }
        if ($pw.Length -lt 8) { Send-Json $Response 400 @{ error = 'Password must be at least 8 characters.' }; return }

        $existing = @($Db.users | Where-Object { $_.email -eq $email }) | Select-Object -First 1
        if ($null -ne $existing) { Send-Json $Response 409 @{ error = 'An account with this email already exists.' }; return }

        $hashed = Hash-Password $pw
        $userId = 'usr_' + (New-RandomHex 6)
        $newUser = [PSCustomObject]@{
            id             = $userId
            name           = $name
            email          = $email
            phone          = $phone
            country        = ''
            favoriteDriver = $driver
            passwordSalt   = $hashed.salt
            passwordHash   = $hashed.hash
            passwordIter   = $hashed.iter
            createdAt      = [DateTime]::UtcNow.ToString('o')
        }
        $Db.users = @($Db.users) + @($newUser)

        $rawToken = New-RandomHex 32
        $maxAge = 60 * 60 * 24 * 7
        $session = [PSCustomObject]@{
            tokenHash = (Get-Sha256Hex $rawToken)
            userId    = $userId
            createdAt = [DateTime]::UtcNow.ToString('o')
            expiresAt = [DateTime]::UtcNow.AddSeconds($maxAge).ToString('o')
        }
        $Db.sessions = @($Db.sessions) + @($session)
        Save-Database $Db

        Set-SessionCookie $Response $rawToken $maxAge
        Send-Json $Response 201 ([PSCustomObject]@{ user = (New-PublicUser $newUser) })
        return
    }

    # POST /api/auth/login
    if ($Path -eq '/api/auth/login' -and $Method -eq 'POST') {
        $body = Read-JsonBody $Request
        if ($null -eq $body) { Send-Json $Response 400 @{ error = 'Invalid JSON body.' }; return }

        $email = ([string]$body.email).Trim().ToLowerInvariant()
        $pw    = [string]$body.password
        $remember = [bool]$body.remember

        $user = @($Db.users | Where-Object { $_.email -eq $email }) | Select-Object -First 1
        if ($null -eq $user -or -not (Test-Password $pw $user.passwordSalt $user.passwordHash ([int]$user.passwordIter))) {
            Send-Json $Response 401 @{ error = 'Invalid email or password.' }
            return
        }

        $rawToken = New-RandomHex 32
        $maxAge = if ($remember) { 60 * 60 * 24 * 30 } else { 60 * 60 * 24 }
        $session = [PSCustomObject]@{
            tokenHash = (Get-Sha256Hex $rawToken)
            userId    = $user.id
            createdAt = [DateTime]::UtcNow.ToString('o')
            expiresAt = [DateTime]::UtcNow.AddSeconds($maxAge).ToString('o')
        }
        $Db.sessions = @($Db.sessions) + @($session)
        Save-Database $Db

        Set-SessionCookie $Response $rawToken $maxAge
        $myBookingsCount = @($Db.bookings | Where-Object { $_.userId -eq $user.id -and $_.status -eq 'CONFIRMED' }).Count
        Send-Json $Response 200 ([PSCustomObject]@{ user = (New-PublicUser $user); activeBookings = $myBookingsCount })
        return
    }

    # POST /api/auth/logout
    if ($Path -eq '/api/auth/logout' -and $Method -eq 'POST') {
        $rawToken = Get-CookieValue $Request $SessionCookieName
        if (-not [string]::IsNullOrWhiteSpace($rawToken)) {
            $tokenHash = Get-Sha256Hex $rawToken
            $Db.sessions = @($Db.sessions | Where-Object { $_.tokenHash -ne $tokenHash })
            Save-Database $Db
        }
        Clear-SessionCookie $Response
        Send-Json $Response 200 @{ ok = $true }
        return
    }

    # GET /api/auth/me
    if ($Path -eq '/api/auth/me' -and $Method -eq 'GET') {
        $auth = Get-AuthenticatedSession $Request $Db
        if ($null -eq $auth) {
            Send-Json $Response 200 ([PSCustomObject]@{ user = $null; activeBookings = 0 })
            return
        }
        $count = @($Db.bookings | Where-Object { $_.userId -eq $auth.user.id -and $_.status -eq 'CONFIRMED' }).Count
        Send-Json $Response 200 ([PSCustomObject]@{ user = (New-PublicUser $auth.user); activeBookings = $count })
        return
    }

    # POST /api/auth/profile (protected)
    if ($Path -eq '/api/auth/profile' -and $Method -eq 'POST') {
        $auth = Get-AuthenticatedSession $Request $Db
        if ($null -eq $auth) { Send-Json $Response 401 @{ error = 'Please sign in first.' }; return }
        $body = Read-JsonBody $Request
        if ($null -eq $body) { Send-Json $Response 400 @{ error = 'Invalid JSON body.' }; return }

        $name = ([string]$body.name).Trim()
        if ($name.Length -lt 2) { Send-Json $Response 400 @{ error = 'Name must be at least 2 characters.' }; return }
        $auth.user.name           = $name
        $auth.user.phone          = ([string]$body.phone).Trim()
        $auth.user.country        = ([string]$body.country).Trim()
        $auth.user.favoriteDriver = ([string]$body.favoriteDriver).Trim()
        Save-Database $Db
        Send-Json $Response 200 ([PSCustomObject]@{ user = (New-PublicUser $auth.user) })
        return
    }

    # POST /api/auth/password (protected)
    if ($Path -eq '/api/auth/password' -and $Method -eq 'POST') {
        $auth = Get-AuthenticatedSession $Request $Db
        if ($null -eq $auth) { Send-Json $Response 401 @{ error = 'Please sign in first.' }; return }
        $body = Read-JsonBody $Request
        if ($null -eq $body) { Send-Json $Response 400 @{ error = 'Invalid JSON body.' }; return }

        $currentPw = [string]$body.currentPassword
        $newPw     = [string]$body.newPassword
        if (-not (Test-Password $currentPw $auth.user.passwordSalt $auth.user.passwordHash ([int]$auth.user.passwordIter))) {
            Send-Json $Response 400 @{ error = 'Current password is incorrect.' }; return
        }
        if ($newPw.Length -lt 8) {
            Send-Json $Response 400 @{ error = 'New password must be at least 8 characters.' }; return
        }

        $hashed = Hash-Password $newPw
        $auth.user.passwordSalt = $hashed.salt
        $auth.user.passwordHash = $hashed.hash
        $auth.user.passwordIter = $hashed.iter
        # Revoke other sessions for security
        $Db.sessions = @($Db.sessions | Where-Object { $_.tokenHash -eq $auth.tokenHash -or $_.userId -ne $auth.user.id })
        Save-Database $Db
        Send-Json $Response 200 @{ ok = $true }
        return
    }

    # POST /api/auth/forgot
    if ($Path -eq '/api/auth/forgot' -and $Method -eq 'POST') {
        $body = Read-JsonBody $Request
        if ($null -eq $body) { Send-Json $Response 400 @{ error = 'Invalid JSON body.' }; return }
        $email = ([string]$body.email).Trim().ToLowerInvariant()
        $user = @($Db.users | Where-Object { $_.email -eq $email }) | Select-Object -First 1
        if ($null -eq $user) {
            Send-Json $Response 200 ([PSCustomObject]@{ ok = $true; message = 'If that email exists, a reset code has been generated.' })
            return
        }
        $code = (New-RandomHex 3).ToUpperInvariant()
        $Db.resetTokens = @($Db.resetTokens | Where-Object { $_.userId -ne $user.id }) + @([PSCustomObject]@{
            userId    = $user.id
            email     = $email
            codeHash  = (Get-Sha256Hex $code)
            expiresAt = [DateTime]::UtcNow.AddMinutes(15).ToString('o')
        })
        Save-Database $Db
        # Localhost demo: return preview code clearly in response so user can complete flow without SMTP
        Send-Json $Response 200 ([PSCustomObject]@{
            ok          = $true
            message     = 'Simulated email sent with a 15-minute reset code.'
            demoCode    = $code
        })
        return
    }

    # POST /api/auth/reset
    if ($Path -eq '/api/auth/reset' -and $Method -eq 'POST') {
        $body = Read-JsonBody $Request
        if ($null -eq $body) { Send-Json $Response 400 @{ error = 'Invalid JSON body.' }; return }
        $email = ([string]$body.email).Trim().ToLowerInvariant()
        $code  = ([string]$body.code).Trim().ToUpperInvariant()
        $newPw = [string]$body.newPassword

        if ($newPw.Length -lt 8) { Send-Json $Response 400 @{ error = 'New password must be at least 8 characters.' }; return }
        $codeHash = Get-Sha256Hex $code
        $now = [DateTime]::UtcNow
        $entry = @($Db.resetTokens | Where-Object {
            $_.email -eq $email -and $_.codeHash -eq $codeHash -and ([DateTime]::Parse($_.expiresAt).ToUniversalTime() -gt $now)
        }) | Select-Object -First 1
        if ($null -eq $entry) { Send-Json $Response 400 @{ error = 'Invalid or expired reset code.' }; return }

        $user = @($Db.users | Where-Object { $_.id -eq $entry.userId }) | Select-Object -First 1
        if ($null -eq $user) { Send-Json $Response 404 @{ error = 'Account not found.' }; return }

        $hashed = Hash-Password $newPw
        $user.passwordSalt = $hashed.salt
        $user.passwordHash = $hashed.hash
        $user.passwordIter = $hashed.iter
        $Db.resetTokens = @($Db.resetTokens | Where-Object { $_.userId -ne $user.id })
        $Db.sessions = @($Db.sessions | Where-Object { $_.userId -ne $user.id })
        Save-Database $Db
        Send-Json $Response 200 @{ ok = $true }
        return
    }

    # GET /api/bookings (protected)
    if ($Path -eq '/api/bookings' -and $Method -eq 'GET') {
        $auth = Get-AuthenticatedSession $Request $Db
        if ($null -eq $auth) { Send-Json $Response 401 @{ error = 'Please sign in to view your bookings.' }; return }
        $mine = @($Db.bookings | Where-Object { $_.userId -eq $auth.user.id } | Sort-Object createdAt -Descending)
        Send-Json $Response 200 ([PSCustomObject]@{ bookings = $mine })
        return
    }

    # POST /api/bookings (protected)
    if ($Path -eq '/api/bookings' -and $Method -eq 'POST') {
        $auth = Get-AuthenticatedSession $Request $Db
        if ($null -eq $auth) { Send-Json $Response 401 @{ error = 'Please sign in or create an account to complete booking.' }; return }
        $body = Read-JsonBody $Request
        if ($null -eq $body) { Send-Json $Response 400 @{ error = 'Invalid JSON body.' }; return }

        $race = @($Db.races | Where-Object { $_.id -eq $body.raceId }) | Select-Object -First 1
        if ($null -eq $race) { Send-Json $Response 404 @{ error = 'Selected Grand Prix not found.' }; return }
        $tier = @($race.tiers | Where-Object { $_.id -eq $body.tierId }) | Select-Object -First 1
        if ($null -eq $tier) { Send-Json $Response 404 @{ error = 'Selected ticket tier not found.' }; return }

        $qty = [int]$body.quantity
        if ($qty -lt 1 -or $qty -gt 8) { Send-Json $Response 400 @{ error = 'Quantity must be between 1 and 8 tickets.' }; return }

        $avail = Get-AvailableCount $tier $race
        if ($avail -lt $qty) { Send-Json $Response 409 @{ error = "Only $avail tickets left in $($tier.name)." }; return }

        $selectedSeats = @()
        if ($tier.reserved) {
            $requested = @($body.seats | ForEach-Object { ([string]$_).Trim().ToUpperInvariant() } | Select-Object -Unique)
            if ($requested.Count -ne $qty) {
                Send-Json $Response 400 @{ error = "Please select exactly $qty seat(s) on the stand map." }; return
            }
            $alreadyBooked = @(Get-TierSeats $race $tier.id)
            $validRegex = "^$($tier.prefix)-[ABCD]0[1-8]$"
            foreach ($s in $requested) {
                if ($s -notmatch $validRegex) { Send-Json $Response 400 @{ error = "Invalid seat ID: $s" }; return }
                if ($alreadyBooked -contains $s) { Send-Json $Response 409 @{ error = "Seat $s was just booked by another fan. Please pick another." }; return }
            }
            $selectedSeats = $requested
        } else {
            for ($k = 1; $k -le $qty; $k++) {
                $selectedSeats += "GA-ZONE"
            }
        }

        $holderName  = ([string]$body.holderName).Trim()
        $holderEmail = ([string]$body.holderEmail).Trim()
        $holderPhone = ([string]$body.holderPhone).Trim()
        if ($holderName.Length -lt 2) { Send-Json $Response 400 @{ error = 'Please provide ticket holder full name.' }; return }
        if ($holderEmail -notmatch '^[^@\s]+@[^@\s]+\.[^@\s]+$') { Send-Json $Response 400 @{ error = 'Please provide a valid confirmation email.' }; return }

        # Validate demo payment (never stores raw card number or CVV)
        $payMethod = ([string]$body.paymentMethod).Trim().ToLowerInvariant()
        $payBrand = 'Demo'
        $payLast4 = '0000'
        if ($payMethod -eq 'card') {
            $digits = ([string]$body.cardNumber) -replace '\D', ''
            if ($digits.Length -lt 13 -or $digits.Length -gt 19) { Send-Json $Response 400 @{ error = 'Please enter a valid card number.' }; return }
            $payLast4 = $digits.Substring($digits.Length - 4)
            $payBrand = if ($digits.StartsWith('4')) { 'Visa' } elseif ($digits.StartsWith('34') -or $digits.StartsWith('37')) { 'Amex' } else { 'Mastercard' }
        } elseif ($payMethod -eq 'upi') {
            $upi = ([string]$body.upiId).Trim()
            if ($upi -notmatch '^[^@\s]+@[^@\s]+$') { Send-Json $Response 400 @{ error = 'Please enter a valid UPI ID (e.g. name@okaxis).' }; return }
            $payBrand = 'UPI'
            $payLast4 = 'UPI'
        } elseif ($payMethod -eq 'wallet') {
            $payBrand = 'Digital Wallet'
            $payLast4 = 'PAY'
        } else {
            Send-Json $Response 400 @{ error = 'Please choose a payment method.' }; return
        }

        $calc = Calculate-Order $tier ([string]$body.passId) $qty $body.addOns ([string]$body.promoCode)
        if (-not [string]::IsNullOrWhiteSpace([string]$body.promoCode) -and $null -ne $calc.promoError) {
            Send-Json $Response 400 @{ error = $calc.promoError }; return
        }

        # Deduct inventory / lock seats
        if ($tier.reserved) {
            $updated = @(Get-TierSeats $race $tier.id) + @($selectedSeats)
            Set-TierSeats $race $tier.id $updated
        } else {
            $tier.remaining = [Math]::Max(0, [int]$tier.remaining - $qty)
        }

        $refSuffix = (New-RandomHex 3).ToUpperInvariant()
        $booking = [PSCustomObject]@{
            id          = 'bkg_' + (New-RandomHex 6)
            reference   = "F1-2026-$refSuffix"
            userId      = $auth.user.id
            raceId      = $race.id
            raceName    = $race.name
            circuit     = $race.circuit
            city        = $race.city
            dateLabel   = "$($race.dateLabel) 2026"
            tierId      = $tier.id
            tierName    = $tier.name
            passId      = $calc.pass.id
            passLabel   = $calc.pass.label
            quantity    = $qty
            seats       = $selectedSeats
            addOns      = $calc.addOns
            promoCode   = if ($null -ne $calc.appliedPromo) { $calc.appliedPromo.code } else { $null }
            subtotal    = $calc.subtotal
            discount    = $calc.discount
            serviceFee  = $calc.serviceFee
            total       = $calc.total
            holderName  = $holderName
            holderEmail = $holderEmail
            holderPhone = $holderPhone
            payment     = [PSCustomObject]@{ method = $payMethod; brand = $payBrand; last4 = $payLast4 }
            status      = 'CONFIRMED'
            createdAt   = [DateTime]::UtcNow.ToString('o')
        }

        $Db.bookings = @($Db.bookings) + @($booking)
        Save-Database $Db

        $activeCount = @($Db.bookings | Where-Object { $_.userId -eq $auth.user.id -and $_.status -eq 'CONFIRMED' }).Count
        Send-Json $Response 201 ([PSCustomObject]@{ booking = $booking; activeBookings = $activeCount; race = (Format-RaceSummary $race) })
        return
    }

    # POST /api/bookings/{id}/cancel (protected)
    if ($Path -match '^/api/bookings/([^/]+)/cancel$' -and $Method -eq 'POST') {
        $auth = Get-AuthenticatedSession $Request $Db
        if ($null -eq $auth) { Send-Json $Response 401 @{ error = 'Please sign in first.' }; return }
        $bookingId = $Matches[1]

        $booking = @($Db.bookings | Where-Object { $_.id -eq $bookingId -and $_.userId -eq $auth.user.id }) | Select-Object -First 1
        if ($null -eq $booking) { Send-Json $Response 404 @{ error = 'Booking not found.' }; return }
        if ($booking.status -eq 'CANCELLED') { Send-Json $Response 400 @{ error = 'Booking is already cancelled.' }; return }

        $booking.status = 'CANCELLED'
        $booking | Add-Member -NotePropertyName cancelledAt -NotePropertyValue ([DateTime]::UtcNow.ToString('o')) -Force

        # Restore inventory / release seats
        $race = @($Db.races | Where-Object { $_.id -eq $booking.raceId }) | Select-Object -First 1
        if ($null -ne $race) {
            $tier = @($race.tiers | Where-Object { $_.id -eq $booking.tierId }) | Select-Object -First 1
            if ($null -ne $tier) {
                if ($tier.reserved) {
                    $toRelease = @($booking.seats)
                    $remaining = @(Get-TierSeats $race $tier.id | Where-Object { $toRelease -notcontains $_ })
                    Set-TierSeats $race $tier.id $remaining
                } else {
                    $tier.remaining = [Math]::Min([int]$tier.capacity, [int]$tier.remaining + [int]$booking.quantity)
                }
            }
        }
        Save-Database $Db

        $activeCount = @($Db.bookings | Where-Object { $_.userId -eq $auth.user.id -and $_.status -eq 'CONFIRMED' }).Count
        Send-Json $Response 200 ([PSCustomObject]@{ booking = $booking; activeBookings = $activeCount })
        return
    }

    Send-Json $Response 404 @{ error = 'API endpoint not found.' }
}

# ─── Start HTTP Listener ────────────────────────────────────────────────────

$listener = $null
$boundPort = $Port
for ($i = 0; $i -lt 20; $i++) {
    $candidate = $Port + $i
    $tryListener = New-Object System.Net.HttpListener
    $tryListener.Prefixes.Add("http://localhost:$candidate/")
    try {
        $tryListener.Start()
        $listener = $tryListener
        $boundPort = $candidate
        break
    } catch {
        try { $tryListener.Close() } catch {}
    }
}

if (-not $listener) {
    Write-Error "Could not bind an available localhost port starting from $Port."
    exit 1
}

$url = "http://localhost:$boundPort/"
Write-Host "Serving $RootFull at $url (API + Auth + DB enabled)" -ForegroundColor Cyan
Write-Host "Database: $DbPath" -ForegroundColor DarkGray
Write-Host "Demo Account: fan@silverarrow.f1 / Formula1!2026" -ForegroundColor DarkGray
[Console]::Out.Flush()

try {
    while ($listener.IsListening) {
        $context  = $listener.GetContext()
        $request  = $context.Request
        $response = $context.Response

        try {
            $rawPath = [System.Uri]::UnescapeDataString($request.Url.AbsolutePath)

            if ($rawPath.StartsWith('/api/', [System.StringComparison]::OrdinalIgnoreCase)) {
                Handle-Api $request $response $rawPath $request.HttpMethod.ToUpperInvariant() $Db
                continue
            }

            if ($rawPath -eq '/' -or [string]::IsNullOrWhiteSpace($rawPath)) {
                $rawPath = '/index.html'
            }

            # Block direct access to private server files & database
            if ($rawPath -match '^/(data|server\.ps1|start\.bat)($|/)' ) {
                $msg = [System.Text.Encoding]::UTF8.GetBytes('Forbidden')
                $response.StatusCode = 403
                $response.ContentType = 'text/plain; charset=utf-8'
                $response.ContentLength64 = $msg.Length
                if ($request.HttpMethod -ne 'HEAD') {
                    $response.OutputStream.Write($msg, 0, $msg.Length)
                }
                continue
            }

            $relative = $rawPath.TrimStart('/').Replace('/', [System.IO.Path]::DirectorySeparatorChar)
            $filePath = [System.IO.Path]::GetFullPath([System.IO.Path]::Combine($RootFull, $relative))

            if (-not $filePath.StartsWith($RootFull, [System.StringComparison]::OrdinalIgnoreCase)) {
                $msg = [System.Text.Encoding]::UTF8.GetBytes('Forbidden')
                $response.StatusCode = 403
                $response.ContentType = 'text/plain; charset=utf-8'
                $response.ContentLength64 = $msg.Length
                if ($request.HttpMethod -ne 'HEAD') {
                    $response.OutputStream.Write($msg, 0, $msg.Length)
                }
                continue
            }

            if (Test-Path -LiteralPath $filePath -PathType Container) {
                $filePath = [System.IO.Path]::Combine($filePath, 'index.html')
            }

            if (-not (Test-Path -LiteralPath $filePath -PathType Leaf)) {
                $msg = [System.Text.Encoding]::UTF8.GetBytes('Not Found')
                $response.StatusCode = 404
                $response.ContentType = 'text/plain; charset=utf-8'
                $response.ContentLength64 = $msg.Length
                if ($request.HttpMethod -ne 'HEAD') {
                    $response.OutputStream.Write($msg, 0, $msg.Length)
                }
                continue
            }

            $ext = [System.IO.Path]::GetExtension($filePath).ToLowerInvariant()
            $contentType = if ($MimeTypes.ContainsKey($ext)) { $MimeTypes[$ext] } else { 'application/octet-stream' }
            $response.ContentType = $contentType

            if ($rawPath.StartsWith('/frames/', [System.StringComparison]::OrdinalIgnoreCase)) {
                $response.Headers['Cache-Control'] = 'public, max-age=31536000, immutable'
            } else {
                $response.Headers['Cache-Control'] = 'no-cache'
            }

            $fileInfo = New-Object System.IO.FileInfo($filePath)
            $response.ContentLength64 = $fileInfo.Length
            $response.StatusCode = 200

            if ($request.HttpMethod -ne 'HEAD') {
                $fs = [System.IO.File]::Open($filePath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::Read)
                try {
                    $fs.CopyTo($response.OutputStream)
                } finally {
                    $fs.Dispose()
                }
            }
        } catch [System.Net.HttpListenerException] {
        } catch [System.IO.IOException] {
        } catch {
            try {
                Send-Json $response 500 @{ error = 'Internal server error.' }
            } catch {}
        } finally {
            try { $response.OutputStream.Close() } catch {}
            try { $response.Close() } catch {}
        }
    }
} finally {
    if ($listener) {
        try { $listener.Stop() } catch {}
        try { $listener.Close() } catch {}
    }
}
