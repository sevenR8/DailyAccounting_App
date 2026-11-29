$chrome = @(
  'C:\Program Files\Google\Chrome\Application\chrome.exe',
  'C:\Program Files (x86)\Google\Chrome\Application\chrome.exe'
) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $chrome) { throw 'Chrome is required for the travel UI smoke test.' }

$tempRoot = [System.IO.Path]::GetFullPath($env:TEMP).TrimEnd('\')
$runId = [guid]::NewGuid().ToString('N')
$outputPath = Join-Path $tempRoot "travel-ui-$runId.html"
$errorPath = Join-Path $tempRoot "travel-ui-$runId.err"
$profilePath = Join-Path $tempRoot "travel-ui-profile-$runId"
$fixturePath = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'fixtures\travel-ui.html')).Path
$fixtureUrl = 'file:///' + $fixturePath.Replace('\', '/')
$chromeArguments = @(
  '--headless=new', '--disable-gpu', '--no-sandbox',
  '--allow-file-access-from-files', '--disable-web-security',
  '--window-size=390,844', '--force-device-scale-factor=1',
  "--user-data-dir=$profilePath", '--virtual-time-budget=1500',
  '--dump-dom', $fixtureUrl
)

$passed = $false
try {
  $process = Start-Process -FilePath $chrome -ArgumentList $chromeArguments -WindowStyle Hidden -PassThru -Wait -RedirectStandardOutput $outputPath -RedirectStandardError $errorPath
  $html = [System.IO.File]::ReadAllText($outputPath)
  $match = [regex]::Match($html, 'data-check="([^"]+)"')
  if (-not $match.Success) {
    Write-Output 'FAIL: travel fixture did not render'
    Get-Content $errorPath -Tail 4
  } else {
    $result = [System.Net.WebUtility]::HtmlDecode($match.Groups[1].Value) | ConvertFrom-Json
    $passed = $process.ExitCode -eq 0 -and $result.dateFits -and $result.dateWrapper -and $result.refund -and $result.suggestions -and $result.amountControl -and $result.suggestionFilled -and $result.savedRefund -and $result.netCash -and $result.dailyTwdShown -and $result.dailyTwdUsesSmallType -and $result.hiddenTravelSummaryFields -and $result.bankComparison -and $result.bankBudget -and $result.savedBankRate -and $result.differenceFits -and $result.differenceBold -and $result.datePairSameRow -and $result.datePairFits -and $result.dateInputsDoNotTouch -and $result.datePairMatchesCashPair
    Write-Output "dateFits=$($result.dateFits) refund=$($result.refund) suggestions=$($result.suggestions) suggestionFilled=$($result.suggestionFilled) savedRefund=$($result.savedRefund) netCash=$($result.netCash) dailyTwdShown=$($result.dailyTwdShown) dailyTwdUsesSmallType=$($result.dailyTwdUsesSmallType) hiddenTravelSummaryFields=$($result.hiddenTravelSummaryFields) bankComparison=$($result.bankComparison) bankBudget=$($result.bankBudget) savedBankRate=$($result.savedBankRate) differenceFits=$($result.differenceFits) differenceBold=$($result.differenceBold) datePairSameRow=$($result.datePairSameRow) datePairFits=$($result.datePairFits) dateInputsDoNotTouch=$($result.dateInputsDoNotTouch) datePairMatchesCashPair=$($result.datePairMatchesCashPair) geometry=$($result.datePairGeometry | ConvertTo-Json -Compress)"
  }
} finally {
  Remove-Item -LiteralPath $outputPath, $errorPath -ErrorAction SilentlyContinue
  $resolvedProfile = [System.IO.Path]::GetFullPath($profilePath)
  if ($resolvedProfile.StartsWith($tempRoot + '\', [StringComparison]::OrdinalIgnoreCase)) {
    Remove-Item -LiteralPath $resolvedProfile -Recurse -Force -ErrorAction SilentlyContinue
  }
}
if (-not $passed) { exit 1 }
