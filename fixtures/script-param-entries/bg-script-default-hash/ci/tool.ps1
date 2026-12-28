param([hashtable]$H = @{ Run = { ./ci/build.ps1 } })
& $H.Run
