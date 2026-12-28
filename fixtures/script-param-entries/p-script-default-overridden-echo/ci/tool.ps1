param([scriptblock]$Block = { ./ci/build.ps1 })
& $Block
