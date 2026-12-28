param([Parameter(ValueFromPipelineByPropertyName)][string]$Name, [scriptblock]$Block)
process { & $Block }
