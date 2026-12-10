<#
.SYNOPSIS
  Create GCP project PROJECTX and deploy PROJX to Cloud Run + Cloud SQL Postgres.

.NOTES
  Sign in first as sosquest01@gmail.com:
    gcloud auth login
    gcloud auth application-default login

  Billing must be enabled on the project (Cloud SQL requires it).
#>

param(
  [string]$ProjectId = "sos-projectx",
  [string]$ProjectName = "PROJECTX",
  [string]$Region = "us-central1",
  [string]$ServiceName = "projx",
  [string]$SqlInstance = "projx-db",
  [string]$DbName = "projx",
  [string]$DbUser = "projx",
  [string]$AppPassword = ""
)

$ErrorActionPreference = "Stop"

function Require-Command($name) {
  if (-not (Get-Command $name -ErrorAction SilentlyContinue)) {
    throw "$name is not on PATH. Open a new terminal after installing the Google Cloud SDK."
  }
}

Require-Command gcloud

Write-Host "==> Active gcloud account:" -ForegroundColor Cyan
gcloud auth list

if (-not $AppPassword) {
  $secure = Read-Host "App unlock password (shared by graders)" -AsSecureString
  $AppPassword = [Runtime.InteropServices.Marshal]::PtrToStringAuto(
    [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  )
}
if (-not $AppPassword) { throw "App password is required." }

$DbPassword = -join ((48..57 + 65..90 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })

Write-Host "==> Ensuring project $ProjectId ($ProjectName)" -ForegroundColor Cyan
$existing = gcloud projects describe $ProjectId --format="value(projectId)" 2>$null
if (-not $existing) {
  gcloud projects create $ProjectId --name=$ProjectName
}

gcloud config set project $ProjectId

Write-Host "==> Checking billing (required for Cloud SQL / Cloud Run)" -ForegroundColor Cyan
$billing = gcloud billing projects describe $ProjectId --format="value(billingAccountName)" 2>$null
if (-not $billing) {
  Write-Host ""
  Write-Host "Billing is not linked to $ProjectId." -ForegroundColor Yellow
  Write-Host "1) Open https://console.cloud.google.com/billing/linkedaccount?project=$ProjectId"
  Write-Host "2) Link a billing account under sosquest01@gmail.com"
  Write-Host "3) Re-run this script."
  exit 1
}

Write-Host "==> Enabling APIs" -ForegroundColor Cyan
gcloud services enable `
  run.googleapis.com `
  sqladmin.googleapis.com `
  cloudbuild.googleapis.com `
  artifactregistry.googleapis.com `
  secretmanager.googleapis.com `
  compute.googleapis.com

Write-Host "==> Ensuring Cloud SQL Postgres instance $SqlInstance" -ForegroundColor Cyan
$inst = gcloud sql instances describe $SqlInstance --format="value(name)" 2>$null
if (-not $inst) {
  gcloud sql instances create $SqlInstance `
    --database-version=POSTGRES_15 `
    --tier=db-custom-2-4096 `
    --region=$Region `
    --storage-size=10 `
    --storage-auto-increase `
    --availability-type=ZONAL `
    --assign-ip
}

Write-Host "==> Ensuring database + user" -ForegroundColor Cyan
$dbExists = gcloud sql databases describe $DbName --instance=$SqlInstance --format="value(name)" 2>$null
if (-not $dbExists) {
  gcloud sql databases create $DbName --instance=$SqlInstance
}

# Create or reset app DB user password
gcloud sql users create $DbUser --instance=$SqlInstance --password=$DbPassword 2>$null
if ($LASTEXITCODE -ne 0) {
  gcloud sql users set-password $DbUser --instance=$SqlInstance --password=$DbPassword
}

$ConnectionName = gcloud sql instances describe $SqlInstance --format="value(connectionName)"

Write-Host "==> Writing secrets" -ForegroundColor Cyan
function Upsert-Secret($name, $value) {
  $exists = gcloud secrets describe $name --format="value(name)" 2>$null
  if (-not $exists) {
    gcloud secrets create $name --replication-policy=automatic
  }
  $tmp = Join-Path $env:TEMP "$name.txt"
  $utf8 = New-Object System.Text.UTF8Encoding $false
  [System.IO.File]::WriteAllText($tmp, $value, $utf8)
  gcloud secrets versions add $name --data-file=$tmp
  Remove-Item $tmp -ErrorAction SilentlyContinue
}

Upsert-Secret "projx-db-password" $DbPassword
Upsert-Secret "projx-app-password" $AppPassword

Write-Host "==> Granting Cloud Run runtime access to SQL + secrets" -ForegroundColor Cyan
$ProjectNumber = gcloud projects describe $ProjectId --format="value(projectNumber)"
$RuntimeSa = "$ProjectNumber-compute@developer.gserviceaccount.com"
gcloud projects add-iam-policy-binding $ProjectId `
  --member="serviceAccount:$RuntimeSa" `
  --role="roles/cloudsql.client" `
  --quiet | Out-Null
gcloud projects add-iam-policy-binding $ProjectId `
  --member="serviceAccount:$RuntimeSa" `
  --role="roles/secretmanager.secretAccessor" `
  --quiet | Out-Null

Write-Host "==> Deploying Cloud Run service $ServiceName (source build)" -ForegroundColor Cyan
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

gcloud run deploy $ServiceName `
  --source=. `
  --region=$Region `
  --platform=managed `
  --allow-unauthenticated `
  --port=8080 `
  --memory=2Gi `
  --cpu=2 `
  --timeout=3600 `
  --concurrency=100 `
  --max-instances=10 `
  --min-instances=2 `
  --no-cpu-throttling `
  --session-affinity `
  --add-cloudsql-instances=$ConnectionName `
  --set-env-vars="INSTANCE_CONNECTION_NAME=$ConnectionName,DB_USER=$DbUser,DB_NAME=$DbName,NODE_ENV=production" `
  --set-secrets="DB_PASSWORD=projx-db-password:latest,APP_PASSWORD=projx-app-password:latest"

$url = gcloud run services describe $ServiceName --region=$Region --format="value(status.url)"
Write-Host ""
Write-Host "Deployed PROJECTX / PROJX" -ForegroundColor Green
Write-Host "URL: $url"
Write-Host "Project: $ProjectId"
Write-Host "Cloud SQL: $ConnectionName"
Write-Host ""
Write-Host "Open the URL, unlock with the app password, and grades will sync live across devices."
