FROM mcr.microsoft.com/windows/servercore
WORKDIR /app
COPY . .
ENTRYPOINT ["powershell", "-File", "ci/build.ps1"]
