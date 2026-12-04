# ---- 1. build the React app ----
FROM node:20-alpine AS web
WORKDIR /web
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# ---- 2. Django API + the built app, one service ----
FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 DJANGO_DEBUG=0 PORT=8000
WORKDIR /app/backend
COPY backend/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY backend/ ./
COPY --from=web /web/dist /app/frontend/dist
# pre-compress the bundle (gzip + brotli) so WhiteNoise can serve it compressed
RUN python -m whitenoise.compress /app/frontend/dist && mkdir -p staticfiles
RUN useradd --create-home app && chown -R app /app
USER app
EXPOSE 8000
# I/O-bound app: one process, many threads (the in-memory forecast cache is shared by all threads)
CMD gunicorn config.wsgi --bind 0.0.0.0:${PORT} --workers 1 --threads 16 --timeout 120 --access-logfile -
