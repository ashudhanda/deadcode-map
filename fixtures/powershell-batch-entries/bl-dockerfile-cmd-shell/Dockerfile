FROM mcr.microsoft.com/windows/servercore
WORKDIR /app
COPY . .
SHELL ["cmd", "/S", "/C"]
RUN ci\build.bat
