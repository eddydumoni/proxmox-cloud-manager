FROM node:22-alpine AS web
WORKDIR /w
COPY frontend/package*.json ./
RUN npm ci
COPY frontend .
RUN npm run build

FROM python:3.13-slim
RUN useradd -r -u 10001 -m pcm && install -d -o pcm /data
WORKDIR /srv
COPY backend/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY backend/app app
COPY --from=web /w/dist static
ENV PCM_DATA=/data PCM_STATIC=/srv/static PYTHONUNBUFFERED=1
USER pcm
EXPOSE 8080
HEALTHCHECK CMD ["python", "-c", "import urllib.request as u; u.urlopen('http://127.0.0.1:8080/api/status', timeout=4)"]
# Un seul processus : la collecte et les opérations tournent en tâche de fond.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8080"]
