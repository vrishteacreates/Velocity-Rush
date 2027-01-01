#!/bin/sh
# Velocity Rush container entrypoint.
#
# SERVICE_MODE controls what runs:
#   all (default) : FastAPI game server + Streamlit command center via main.py
#   api           : only FastAPI on $PORT (default 8000) - also serves /game/
#   ui            : only Streamlit on $PORT (default 8501), talking to VELOCITY_API_URL
set -eu

MODE="${SERVICE_MODE:-all}"

case "$MODE" in
  api)
    exec python -m uvicorn backend.main:app --host 0.0.0.0 --port "${PORT:-8000}"
    ;;
  ui)
    export VELOCITY_API_URL="${VELOCITY_API_URL:-http://127.0.0.1:8000}"
    exec python -m streamlit run streamlit_app.py \
      --server.address 0.0.0.0 \
      --server.port "${PORT:-8501}" \
      --server.headless true \
      --browser.gatherUsageStats false
    ;;
  all|*)
    exec python main.py \
      --host 0.0.0.0 \
      --api-port "${VELOCITY_API_PORT:-8000}" \
      --ui-port "${VELOCITY_UI_PORT:-8501}" \
      --no-browser
    ;;
esac
