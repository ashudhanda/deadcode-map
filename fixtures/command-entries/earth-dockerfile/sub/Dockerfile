FROM node:22
WORKDIR /app
COPY . /app
ARG tool=default-tool.js
RUN node $tool
RUN node ctx-runner.js
