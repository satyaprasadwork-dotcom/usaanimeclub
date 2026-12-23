param(
  [string]$Profile = "usaanimeclub",
  [string]$Region = "ap-south-1"
)

$ErrorActionPreference = "Stop"
$backendScript = Join-Path $PSScriptRoot "deploy-chat-backend.ps1"

& $backendScript -Environment production -Profile $Profile -Region $Region
if ($LASTEXITCODE -ne 0) { throw "Production backend deployment failed." }

& aws amplifygen3 deploy --env production --region $Region --profile $Profile
if ($LASTEXITCODE -ne 0) { throw "Production Amplify deployment failed." }

Write-Output "Production backend and frontend deployment completed."

