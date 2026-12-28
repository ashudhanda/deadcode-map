param([scriptblock]$Block)
function Invoke-WithBlock { param([scriptblock]$Inner) & $Inner }
Invoke-WithBlock -Inner $Block
