let dir = $env.FILE_PWD
node ($dir | path join runner.js)
