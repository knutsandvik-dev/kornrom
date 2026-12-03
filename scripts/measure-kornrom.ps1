param(
    [int]$IntervalSeconds = 2,
    [int]$DurationMinutes = 15,
    [string]$OutputPath = ""
)
$ErrorActionPreference = 'Stop'
if ($IntervalSeconds -lt 1 -or $IntervalSeconds -gt 60) { throw 'IntervalSeconds must be 1..60' }
if ($DurationMinutes -lt 1 -or $DurationMinutes -gt 120) { throw 'DurationMinutes must be 1..120' }
if ([string]::IsNullOrWhiteSpace($OutputPath)) {
    $folder = Join-Path $env:USERPROFILE 'Documents\Kornrom-malinger'
    New-Item -ItemType Directory -Force -Path $folder | Out-Null
    $OutputPath = Join-Path $folder ("kornrom-memory-{0}.csv" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
}
$parent = Split-Path -Parent $OutputPath
if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
$rows = [System.Collections.Generic.List[object]]::new()
$end = (Get-Date).AddMinutes($DurationMinutes)
Write-Host "Monitoring kornrom.exe every $IntervalSeconds seconds. Ctrl+C to stop."
Write-Host "CSV: $OutputPath"
try {
    while ((Get-Date) -lt $end) {
        $processes = @(Get-Process -Name kornrom -ErrorAction SilentlyContinue)
        foreach ($proc in $processes) {
            try {
                $proc.Refresh()
                $rows.Add([pscustomobject]@{
                    Timestamp = (Get-Date).ToString('o')
                    PID = $proc.Id
                    WorkingSetMB = [math]::Round($proc.WorkingSet64 / 1MB, 2)
                    PrivateMemoryMB = [math]::Round($proc.PrivateMemorySize64 / 1MB, 2)
                    CpuSeconds = [math]::Round($proc.CPU, 2)
                    Handles = $proc.HandleCount
                })
            } catch { Write-Warning "Process ended during sample: $_" }
        }
        Start-Sleep -Seconds $IntervalSeconds
    }
} finally {
    if ($rows.Count -gt 0) {
        $rows | Export-Csv -LiteralPath $OutputPath -NoTypeInformation -Encoding UTF8
        $max = ($rows | Measure-Object -Property PrivateMemoryMB -Maximum).Maximum
        $first = $rows[0].PrivateMemoryMB
        $last = $rows[$rows.Count - 1].PrivateMemoryMB
        Write-Host "Samples: $($rows.Count); first private MB: $first; last private MB: $last; peak private MB: $max"
        Write-Host "Saved: $OutputPath"
    } else {
        Write-Warning 'No kornrom.exe process was detected. No CSV generated.'
    }
}
