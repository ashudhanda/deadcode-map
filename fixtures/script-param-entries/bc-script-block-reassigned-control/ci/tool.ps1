param([scriptblock]$Block)
$Block = { Write-Host hi }
& $Block
