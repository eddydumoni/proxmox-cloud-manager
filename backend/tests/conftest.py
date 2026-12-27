import datetime
import os
import socket
import tempfile
import threading
import time
from pathlib import Path

TMP = Path(tempfile.mkdtemp())
os.environ.setdefault("PCM_DATA", str(TMP))
os.environ["PCM_WORKERS"] = "0"
os.environ["PCM_METRICS_TOKEN"] = "jeton"

import pytest  # noqa: E402
import uvicorn  # noqa: E402
from cryptography import x509  # noqa: E402
from cryptography.hazmat.primitives import hashes, serialization  # noqa: E402
from cryptography.hazmat.primitives.asymmetric import ec  # noqa: E402
from cryptography.x509.oid import NameOID  # noqa: E402


def certificate(name):
    """Certificat auto-signé, comme celui d'un hyperviseur fraîchement installé."""
    key = ec.generate_private_key(ec.SECP256R1())
    n = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, name)])
    t = datetime.datetime.now(datetime.timezone.utc)
    crt = (x509.CertificateBuilder().subject_name(n).issuer_name(n).public_key(key.public_key())
           .serial_number(x509.random_serial_number()).not_valid_before(t - datetime.timedelta(1))
           .not_valid_after(t + datetime.timedelta(30)).sign(key, hashes.SHA256()))
    k, c = TMP / f"{name}.key", TMP / f"{name}.crt"
    k.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    c.write_bytes(crt.public_bytes(serialization.Encoding.PEM))
    return str(k), str(c)


def serve(app, name):
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    k, c = certificate(name)
    srv = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, ssl_keyfile=k, ssl_certfile=c, log_level="error"))
    threading.Thread(target=srv.run, daemon=True).start()
    while not srv.started:
        time.sleep(0.05)
    return port


@pytest.fixture(scope="session")
def pve():
    import pve_replay
    return serve(pve_replay.app, "pve")


@pytest.fixture(scope="session")
def ahv():
    import prism_mock
    return serve(prism_mock.app, "prism")


@pytest.fixture(scope="session")
def client():
    from fastapi.testclient import TestClient

    from app.main import app
    with TestClient(app, headers={"X-PCM": "1"}) as c:
        yield c
