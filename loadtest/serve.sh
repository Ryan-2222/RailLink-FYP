#!/bin/sh
# Start the API the way the load test measures it: several Gunicorn worker
# processes, each running the FastAPI app. The dev Compose file does not use
# this script. Its image command is still a single uvicorn process.
set -eu

workers="${WEB_CONCURRENCY:-2}"
case "$workers" in
  ''|*[!0-9]*)
    echo "WEB_CONCURRENCY must be a positive integer, got: ${workers}" >&2
    exit 1
    ;;
esac
if [ "$workers" -lt 1 ]; then
  echo "WEB_CONCURRENCY must be at least 1" >&2
  exit 1
fi

python - <<'PY'
import time

from sqlalchemy.exc import OperationalError

import app.models  # noqa: F401  — register tables before create_all
from app.db import engine, ensure_runtime_schema

last = None
for _ in range(30):
    try:
        with engine.connect() as conn:
            conn.exec_driver_sql("SELECT 1")
        ensure_runtime_schema()
        break
    except OperationalError as error:
        last = error
        time.sleep(1)
else:
    raise SystemExit(f"MySQL is not reachable: {last}")
print("schema ready", flush=True)
PY

echo "starting gunicorn with ${workers} uvicorn workers" >&2
exec gunicorn app.main:app \
  --worker-class uvicorn.workers.UvicornWorker \
  --workers "$workers" \
  --bind 0.0.0.0:8000 \
  --timeout 120 \
  --graceful-timeout 30 \
  --keep-alive 5 \
  --worker-tmp-dir /dev/shm \
  --access-logfile /dev/null \
  --error-logfile -
