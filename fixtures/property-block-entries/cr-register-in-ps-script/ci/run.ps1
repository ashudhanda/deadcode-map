Register-ObjectEvent $timer Elapsed -Action { ./ci/build.ps1 }
