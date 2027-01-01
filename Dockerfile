# syntax=docker/dockerfile:1
# Velocity Rush — single image containing both the FastAPI race server and the
# Streamlit command center. By default (`SERVICE_MODE=all`) both run on ports
# 8000 (game + API) and 8501 (Streamlit UI). Set SERVICE_MODE=api or ui to run
# one service per container / platform (e.g. Render Docker services with $PORT).
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    STREAMLIT_SERVER_HEADLESS=true \
    STREAMLIT_BROWSER_GATHER_USAGE_STATS=false

WORKDIR /app

# Dependencies first for better layer caching.
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

# Application code (respects .dockerignore: no venv, caches, local database).
COPY . .
RUN mkdir -p data && chmod +x scripts/start.sh

ENV SERVICE_MODE=all \
    VELOCITY_API_PORT=8000 \
    VELOCITY_UI_PORT=8501

# 8000 = FastAPI + WebSocket + standalone game (/game/)
# 8501 = Streamlit command center (embeds /game/ as a custom component)
EXPOSE 8000 8501

HEALTHCHECK --interval=30s --timeout=5s --start-period=25s --retries=3 \
  CMD python -c "import os, urllib.request; mode=os.environ.get('SERVICE_MODE','all'); port=os.environ.get('PORT') or (os.environ.get('VELOCITY_UI_PORT','8501') if mode=='ui' else os.environ.get('VELOCITY_API_PORT','8000')); path='/api/health' if mode!='ui' else '/_stcore/health'; urllib.request.urlopen('http://127.0.0.1:%s%s' % (port, path), timeout=3).read(1)" || exit 1

CMD ["sh", "scripts/start.sh"]
