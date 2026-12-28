param([scriptblock]$Block)
function Invoke-It { & $Block }
Invoke-It
