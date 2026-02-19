Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$cloudflaredPath = 'C:\Program Files (x86)\cloudflared\cloudflared.exe'

if (-not (Test-Path $cloudflaredPath)) {
  Write-Error "cloudflared not found at: $cloudflaredPath"
}

Write-Host 'Starting Expo web on port 8082 (new CMD window)...'
Start-Process -FilePath 'cmd.exe' `
  -WorkingDirectory $projectRoot `
  -ArgumentList '/k', 'npx expo start --web --port 8082'

Start-Sleep -Seconds 6

Write-Host 'Stopping previous Cloudflare tunnel processes...'
Get-Process -Name 'cloudflared' -ErrorAction SilentlyContinue | Stop-Process -Force

Write-Host 'Starting Cloudflare tunnel (new CMD window)...'
$cloudflaredCmd = "`"$cloudflaredPath`" tunnel --url http://127.0.0.1:8082 --no-autoupdate"
Start-Process -FilePath 'cmd.exe' `
  -WorkingDirectory $projectRoot `
  -ArgumentList '/k', $cloudflaredCmd

Write-Host 'Done. Use the fresh https://...trycloudflare.com URL from the Cloudflare CMD window.'
