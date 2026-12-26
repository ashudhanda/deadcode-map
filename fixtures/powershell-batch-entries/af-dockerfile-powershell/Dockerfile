FROM mcr.microsoft.com/windows/servercore
WORKDIR /app
COPY . .
SHELL ["powershell", "-Command"]
RUN ./ci/build.ps1
