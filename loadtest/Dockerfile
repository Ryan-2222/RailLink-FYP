# Image for docker-compose.loadtest.yml only.
# backend/Dockerfile stays the dev image: one uvicorn process, no Gunicorn command.

FROM python:3.12-slim

WORKDIR /app

COPY backend/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY backend/app ./app
# demo_window imports backup.seed while the API is starting.
COPY backend/backup ./backup
COPY loadtest/serve.sh /serve.sh

ENV PYTHONUNBUFFERED=1
EXPOSE 8000

CMD ["/bin/sh", "/serve.sh"]
