FROM node:20-alpine
WORKDIR /app
COPY build-root.js .
COPY ci/gen.js ci/gen.js
RUN node build-root.js && node ci/gen.js
COPY server.js .
CMD ["node", "server.js"]
# RUN node commentctl.js
RUN echo node echoctl.js
