# AI-Box container verification script (ASCII only, PowerShell 5 compatible)
# Prerequisite: Docker Desktop installed and engine running. Run from repo root:
#   powershell -ExecutionPolicy Bypass -File scripts\verify-container.ps1
#
# Checks:
#   1. Build images and start compose stack
#   2. /api/health reachable through nginx reverse proxy
#   3. Data volume file exists (/data/ai-box.db)
#   4. Register account, then SSE streaming chat (count delta events)
#   5. Restart server, login again with same account (persistence)
#   6. Frontend page reachable

$ErrorActionPreference = 'Stop'

$port = if ($env:WEB_PORT) { $env:WEB_PORT } else { '8080' }
$base = "http://localhost:$port"
$jar = Join-Path $env:TEMP 'ai-box-verify-cookies.txt'
$bodyFile = Join-Path $env:TEMP 'ai-box-verify-body.json'
$user = "verify_$(Get-Random -Maximum 999999)"
$pass = 'Passw0rd123'

function Step([string]$name) { Write-Host ""; Write-Host "=== $name ===" -ForegroundColor Cyan }
function Fail([string]$msg) { Write-Host "FAIL: $msg" -ForegroundColor Red; exit 1 }
function Wait-Health([int]$tries = 60) {
  for ($i = 0; $i -lt $tries; $i++) {
    $code = curl.exe -s -o NUL -w '%{http_code}' "$base/api/health"
    if ($code -eq '200') { return }
    Start-Sleep -Seconds 5
  }
  Fail "health check failed after $tries retries"
}
function Post-Json([string]$url, [hashtable]$payload, [string[]]$extraArgs) {
  ($payload | ConvertTo-Json -Compress) | Set-Content -Path $bodyFile -Encoding ASCII
  $curlArgs = @('-s', '-b', $jar, '-c', $jar, '-H', 'Content-Type: application/json', '--data-binary', "@$bodyFile") + $extraArgs + @($url)
  return (curl.exe @curlArgs)
}

$repoRoot = Split-Path -Parent $PSScriptRoot
$mirror = $env:REGISTRY_MIRROR
if ($mirror) {
  Step "Pre-pull base images via mirror ($mirror)"
  $images = @('docker/dockerfile:1')
  foreach ($df in @('server/Dockerfile', 'web/Dockerfile')) {
    $path = Join-Path $repoRoot $df
    foreach ($line in (Get-Content $path)) {
      if ($line -match '^\s*FROM\s+') {
        $token = ($line -split '\s+' | Where-Object { $_ -and $_ -notmatch '^-' -and $_ -notmatch '^(?i)(FROM|AS)$' })[0]
        if ($token) { $images += $token }
      }
    }
  }
  $images = $images | Select-Object -Unique
  foreach ($img in $images) {
    $mirrorRef = if ($img -match '/') { "$mirror/$img" } else { "$mirror/library/$img" }
    Write-Host "pull $mirrorRef -> $img"
    docker pull $mirrorRef
    if ($LASTEXITCODE -ne 0) { Fail "pull failed: $mirrorRef" }
    docker tag $mirrorRef $img
    if ($LASTEXITCODE -ne 0) { Fail "tag failed: $img" }
  }
}

Step 'Build images'
if ($mirror) {
  docker compose build --build-arg "BUILDKIT_SYNTAX=$mirror/docker/dockerfile:1"
} else {
  docker compose build
}
if ($LASTEXITCODE -ne 0) { Fail 'docker compose build failed' }

Step 'Start stack'
docker compose up -d
if ($LASTEXITCODE -ne 0) { Fail 'docker compose up failed' }

Step 'Wait for health check'
Wait-Health
Write-Host 'OK: /api/health returned 200'

Step 'Check data volume'
docker compose exec -T server ls -l /data
if ($LASTEXITCODE -ne 0) { Fail 'cannot read /data inside container' }

Step 'Create invite code (CLI inside container)'
$inviteOut = docker compose exec -T server node dist/scripts/invite-create.js --count 1 | Out-String
$invite = ([regex]::Match($inviteOut, '[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}')).Value
if (-not $invite) { Fail "cannot parse invite code from CLI output: $inviteOut" }
Write-Host "invite code: $invite"

Step 'Register account'
if (Test-Path $jar) { Remove-Item $jar -Force }
$reg = Post-Json "$base/api/auth/register" @{ username = $user; password = $pass; invite_code = $invite } @()
Write-Host $reg

Step 'Verify session'
$me = curl.exe -s -b $jar "$base/api/users/me"
Write-Host $me
if ($me -notmatch $user) { Fail 'no valid session after register' }

Step 'SSE streaming chat (nginx must not buffer)'
$stream = Post-Json "$base/api/persona/chat" @{ message = 'Hello, introduce yourself' } @('-N')
$deltaCount = ([regex]::Matches($stream, 'event: delta')).Count
$hasMeta = $stream -match 'event: meta'
$hasDone = $stream -match 'event: done'
Write-Host "meta=$hasMeta delta=$deltaCount done=$hasDone"
if (-not $hasMeta -or -not $hasDone) { Fail 'SSE event sequence incomplete (meta or done missing)' }
if ($deltaCount -lt 2) { Fail "only $deltaCount delta events; stream looks buffered by proxy" }

Step 'Restart server and verify persistence'
docker compose restart server
if ($LASTEXITCODE -ne 0) { Fail 'restart failed' }
Wait-Health

$login = Post-Json "$base/api/auth/login" @{ username = $user; password = $pass } @()
Write-Host $login
if ($login -notmatch $user) { Fail 'cannot login after restart; data not persisted' }

Step 'Frontend reachable'
$pageCode = curl.exe -s -o NUL -w '%{http_code}' "$base/login"
if ($pageCode -ne '200') { Fail "frontend returned $pageCode" }

Write-Host ""
Write-Host 'ALL CONTAINER CHECKS PASSED' -ForegroundColor Green
Write-Host "Entry: $base   (cleanup: docker compose down -v)"
