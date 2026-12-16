param(
  [string]$OutputDir = "artifacts/docker-images"
)

$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
$absoluteOutputDir = Join-Path $repoRoot $OutputDir

$images = @(
  @{
    Stable = "obsidian-radio-api:latest"
    Legacy = "infra-api:latest"
    Archive = "obsidian-radio-api.tar"
  }
  @{
    Stable = "obsidian-radio-web:latest"
    Legacy = "infra-web:latest"
    Archive = "obsidian-radio-web.tar"
  }
  @{
    Stable = "obsidian-radio-worker:latest"
    Legacy = "infra-worker:latest"
    Archive = "obsidian-radio-worker.tar"
  }
)

function Test-DockerImage([string]$Name) {
  cmd /c "docker image inspect $Name >nul 2>nul"
  return $LASTEXITCODE -eq 0
}

New-Item -ItemType Directory -Force -Path $absoluteOutputDir | Out-Null

foreach ($image in $images) {
  if (-not (Test-DockerImage $image.Stable)) {
    if (-not (Test-DockerImage $image.Legacy)) {
      throw "Missing local image '$($image.Stable)' and fallback '$($image.Legacy)'. Build the stack first."
    }

    docker tag $image.Legacy $image.Stable
    if ($LASTEXITCODE -ne 0) {
      throw "Failed to tag $($image.Legacy) as $($image.Stable)."
    }
  }

  $archivePath = Join-Path $absoluteOutputDir $image.Archive
  docker save -o $archivePath $image.Stable
  if ($LASTEXITCODE -ne 0) {
    throw "Failed to export $($image.Stable) to $archivePath."
  }
}

$manifest = [ordered]@{
  exportedAt = (Get-Date).ToString("s")
  images = $images | ForEach-Object {
    [ordered]@{
      image = $_.Stable
      archive = $_.Archive
    }
  }
}

$manifest | ConvertTo-Json -Depth 3 | Set-Content -Encoding UTF8 (Join-Path $absoluteOutputDir "manifest.json")

Write-Output "Exported Docker images to $absoluteOutputDir"
