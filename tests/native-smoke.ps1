# Compatibility entry point for the running-app check. No registry changes.
$ErrorActionPreference = 'Stop'
if ($args.Count -ne 0) { throw 'Start the Windows app first and run this check without arguments.' }
node (Join-Path $PSScriptRoot 'native-smoke.mjs')
if ($LASTEXITCODE -ne 0) { throw "Desktop check failed with exit code $LASTEXITCODE" }
