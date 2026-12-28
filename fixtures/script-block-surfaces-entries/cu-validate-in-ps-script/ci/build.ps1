function Invoke-Build { param([ValidateScript({ ./ci/helper.ps1; $true })][string]$Name) }
Invoke-Build -Name x
