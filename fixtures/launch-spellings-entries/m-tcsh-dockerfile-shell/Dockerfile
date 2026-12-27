FROM alpine
WORKDIR /app
COPY . .
SHELL ["tcsh", "-c"]
RUN node ci/runner.js
