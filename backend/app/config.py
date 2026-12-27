"""Configuration lue dans les variables d'environnement PCM_*."""
import os
from pathlib import Path

DATA = Path(os.getenv("PCM_DATA", "data")).resolve()
DATA.mkdir(parents=True, exist_ok=True)

DATABASE_URL = os.getenv("PCM_DATABASE_URL", f"sqlite:///{DATA / 'pcm.db'}")
SECRET_KEY = os.getenv("PCM_SECRET_KEY", "")
POLL_SECONDS = max(10, int(os.getenv("PCM_POLL_SECONDS", "60")))
RETENTION_DAYS = int(os.getenv("PCM_RETENTION_DAYS", "14"))
COOKIE_SECURE = os.getenv("PCM_COOKIE_SECURE", "0") == "1"
METRICS_TOKEN = os.getenv("PCM_METRICS_TOKEN", "")
SESSION_HOURS = int(os.getenv("PCM_SESSION_HOURS", "12"))
STATIC = Path(os.getenv("PCM_STATIC", Path(__file__).resolve().parents[2] / "frontend" / "dist"))
WORKERS = os.getenv("PCM_WORKERS", "1") == "1"  # collecte en arrière-plan (coupée dans les tests)
