"""Affiche les requêtes exactes que le connecteur Proxmox envoie pendant un cycle de vie complet."""
import json
import ssl
import sys
from urllib.parse import parse_qsl

sys.path[:0] = ["backend", "backend/tests"]
import pve_replay  # noqa: E402
from conftest import serve  # noqa: E402

from app.providers import make  # noqa: E402

port, log = serve(pve_replay.app, "pve"), []
p = make("proxmox", host="127.0.0.1", port=port, username="portail@pve!pcm", secret="secret-de-test", pool="LAB",
         cert_pem=ssl.get_server_certificate(("127.0.0.1", port)))
p.http.event_hooks["request"].append(lambda r: log.append(
    [r.method, r.url.raw_path.decode().removeprefix("/api2/json"), dict(parse_qsl(r.read().decode()))])
    if "/tasks/" not in r.url.path and (r.method != "GET" or "snapshot" in r.url.path) else None)
for spec in (dict(type="ct", name="pcm-essai-ct", image="ISO:vztmpl/debian-13-standard_13.6-1_amd64.tar.zst", ip="manual", mem_mb=256, disk_gb=2,
                  password="MOTDEPASSE"),
             dict(type="vm", name="pcm-essai-vm", image="ISO:iso/debian-13.4.0-amd64-netinst.iso", mem_mb=512, disk_gb=2)):
    ref = p.create({**spec, "node": "proxmox-01", "storage": "local-lvm", "network": "LAB", "cpus": 1, "start": True}, lambda *_: None)
    p.wait(p.snapshot_create(ref, "avant-maj", "Essai du portail"))
    p.console(ref)
    p.wait(p.power(ref, "stop"))
    p.wait(p.snapshot_rollback(ref, p.snapshots(ref)[0]["id"]))
    p.wait(p.resize(ref, 2, 640))
    p.wait(p.snapshot_delete(ref, "avant-maj"))
    p.wait(p.delete(ref))
print(json.dumps(log, ensure_ascii=False))
