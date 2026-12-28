<#
.SYNOPSIS
Runs a block.
#>
param([scriptblock]$Block)
& $Block
