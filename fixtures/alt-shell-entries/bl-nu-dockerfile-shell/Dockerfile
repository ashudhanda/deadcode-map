FROM alpine
WORKDIR /app
COPY . .
SHELL ["nu", "-c"]
RUN ./ci/build.nu
