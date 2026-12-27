FROM python:3.12
WORKDIR /app
ENV PYTHONPATH=/app/src
COPY . .
RUN python3 -c "import ci.runner"
