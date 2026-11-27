Push-Location $PSScriptRoot\..
try {
  Write-Host "1/4 Checking Supabase CLI login..."
  $prev = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $projects = & npx --yes supabase projects list 2>&1
  $code = $LASTEXITCODE
  $ErrorActionPreference = $prev
  if ($code -ne 0 -or (($projects | Out-String) -match "Invalid access token|Access token not provided|Unauthorized")) {
    Write-Host "Supabase login required. Opening browser login..."
    & npx --yes supabase login
    if ($LASTEXITCODE -ne 0) { throw "Supabase login failed." }
  }
  Write-Host "2/4 Linking project lcgpgyncmdsidgbtpjoy..."
  & npx --yes supabase link --project-ref lcgpgyncmdsidgbtpjoy
  if ($LASTEXITCODE -ne 0) { throw "supabase link failed." }
  Write-Host "3/4 Pushing DB migration (20261127000000_solana_batch_distribution.sql)..."
  & npx --yes supabase db push
  if ($LASTEXITCODE -ne 0) { throw "supabase db push failed." }
  Write-Host "4/4 Deploying Edge Function: api..."
  & npx --yes supabase functions deploy api --project-ref lcgpgyncmdsidgbtpjoy --no-verify-jwt
  if ($LASTEXITCODE -ne 0) { throw "supabase functions deploy failed." }
  Write-Host "DONE! Supabase migration and api Edge Function deployed."
} finally {
  Pop-Location
}
