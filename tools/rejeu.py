"""Lance le serveur de rejeu Proxmox sur https://127.0.0.1:8006, pour essayer le portail sans hyperviseur."""
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[1] / "backend"
sys.path[:0] = [str(root / "tests"), str(root)]
import pve_replay  # noqa: E402
import uvicorn  # noqa: E402
from conftest import certificate  # noqa: E402

key, crt = certificate("pve")
print("Jeton : portail@pve!pcm   Secret : secret-de-test   Pool : LAB")
uvicorn.run(pve_replay.app, host="127.0.0.1", port=8006, ssl_keyfile=key, ssl_certfile=crt, log_level="error")
