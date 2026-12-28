param([ValidateScript({ ./ci/helper.ps1; $true })][string]$Name, [scriptblock]$Block)
& $Block
