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

function Send-Json($Response, [int]$StatusCode, $Payload) {
    $json = $Payload | ConvertTo-Json -Depth 6 -Compress
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
    $Response.StatusCode = $StatusCode
    $Response.ContentType = 'application/json; charset=utf-8'
    $Response.Headers['Cache-Control'] = 'no-store'
    $Response.Headers['X-Content-Type-Options'] = 'nosniff'
    $Response.ContentLength64 = $bytes.Length
    $Response.OutputStream.Write($bytes, 0, $bytes.Length)
}

function Send-Text($Response, [int]$StatusCode, [string]$Text, [string]$HttpMethod) {
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($Text)
    $Response.StatusCode = $StatusCode
    $Response.ContentType = 'text/plain; charset=utf-8'
    $Response.ContentLength64 = $bytes.Length
    if ($HttpMethod -ne 'HEAD') {
        $Response.OutputStream.Write($bytes, 0, $bytes.Length)
    }
}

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
Write-Host "Silver Arrow Local Dev Server: $url" -ForegroundColor Cyan
Write-Host "Backend: Supabase PostgreSQL + Supabase Auth (legacy JSON DB retired)" -ForegroundColor DarkGray
Write-Host "Note: Node serverless endpoints (/api/payments/*, /api/webhooks/*, /api/admin/*) run on Vercel." -ForegroundColor DarkGray
[Console]::Out.Flush()

try {
    while ($listener.IsListening) {
        $context  = $listener.GetContext()
        $request  = $context.Request
        $response = $context.Response

        try {
            $rawPath = [System.Uri]::UnescapeDataString($request.Url.AbsolutePath)
            $method  = $request.HttpMethod.ToUpperInvariant()

            if ($rawPath -eq '/api/health') {
                Send-Json $response 200 @{
                    status = 'ok'
                    service = 'silver-arrow-local-dev'
                    integrations = @{
                        supabaseServerConfigured = $false
                        razorpayConfigured = $false
                        razorpayWebhookConfigured = $false
                        razorpayMode = 'unconfigured'
                        emailConfigured = $false
                        liveTimingConfigured = $false
                        raceDataFeedConfigured = $false
                    }
                    note = 'Local PowerShell server serves static assets only; deploy to Vercel for Node serverless payment/webhook/refund APIs.'
                }
                continue
            }

            if ($rawPath -eq '/api' -or $rawPath -eq '/api/' -or $rawPath -eq '/api/index.js') {
                Send-Json $response 410 @{ error = 'Legacy mock API endpoint retired. Supabase is the authoritative backend.' }
                continue
            }

            if ($rawPath.StartsWith('/api/', [System.StringComparison]::OrdinalIgnoreCase)) {
                Send-Json $response 503 @{ error = 'Serverless payment/admin API routes require Vercel Node.js runtime and configured environment variables.' }
                continue
            }

            if ($rawPath -eq '/' -or [string]::IsNullOrWhiteSpace($rawPath)) {
                $rawPath = '/index.html'
            }

            # Block private / server / migration / secret files from HTTP serving
            if ($rawPath -match '^/(data|supabase|tests|api|\.git|\.env|server\.ps1|start\.bat|vercel\.json|package\.json)($|/|\.)') {
                Send-Text $response 403 'Forbidden' $method
                continue
            }

            $relative = $rawPath.TrimStart('/').Replace('/', [System.IO.Path]::DirectorySeparatorChar)
            $filePath = [System.IO.Path]::GetFullPath([System.IO.Path]::Combine($RootFull, $relative))

            if (-not $filePath.StartsWith($RootFull, [System.StringComparison]::OrdinalIgnoreCase)) {
                Send-Text $response 403 'Forbidden' $method
                continue
            }

            if (Test-Path -LiteralPath $filePath -PathType Container) {
                $filePath = [System.IO.Path]::Combine($filePath, 'index.html')
            }

            if (-not (Test-Path -LiteralPath $filePath -PathType Leaf)) {
                Send-Text $response 404 'Not Found' $method
                continue
            }

            $ext = [System.IO.Path]::GetExtension($filePath).ToLowerInvariant()
            $response.ContentType = if ($MimeTypes.ContainsKey($ext)) { $MimeTypes[$ext] } else { 'application/octet-stream' }
            $response.Headers['X-Content-Type-Options'] = 'nosniff'

            if ($rawPath.StartsWith('/frames/', [System.StringComparison]::OrdinalIgnoreCase) -or $rawPath.StartsWith('/assets/', [System.StringComparison]::OrdinalIgnoreCase)) {
                $response.Headers['Cache-Control'] = 'public, max-age=31536000, immutable'
            } else {
                $response.Headers['Cache-Control'] = 'no-cache'
            }

            $fileInfo = New-Object System.IO.FileInfo($filePath)
            $response.ContentLength64 = $fileInfo.Length
            $response.StatusCode = 200

            if ($method -ne 'HEAD') {
                $fs = [System.IO.File]::Open($filePath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::Read)
                try { $fs.CopyTo($response.OutputStream) } finally { $fs.Dispose() }
            }
        } catch [System.Net.HttpListenerException] {
        } catch [System.IO.IOException] {
        } catch {
            try { Send-Json $response 500 @{ error = 'Internal server error.' } } catch {}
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
