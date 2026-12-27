import time

import pytest
from starlette.websockets import WebSocketDisconnect

from app import collector, core
from app.db import Managed, Operation, Rule, Sample, Session, now

ADMIN, USER = ("admin", "motdepasse-admin"), ("alice", "motdepasse-alice")
SPEC = dict(type="ct", node="proxmox-01", image="ISO:vztmpl/debian-13-standard_13.6-1_amd64.tar.zst", storage="local-lvm",
            network="LAB", cpus=1, mem_mb=512, disk_gb=4, ip="manual", start=True)


def as_(c, who):
    c.cookies.clear()
    assert c.post("/api/login", json={"username": who[0], "password": who[1]}).status_code == 200


def done(c, oid):
    for _ in range(100):
        o = next(o for o in c.get("/api/operations").json() if o["id"] == oid)
        if o["status"] != "running":
            time.sleep(0.1)  # le temps que l'inventaire soit relu
            return o
        time.sleep(0.1)
    raise AssertionError("opération sans fin")


@pytest.fixture(scope="module", autouse=True)
def ready(client, pve):
    import pve_replay
    pve_replay.reset()
    assert client.get("/api/status").json()["ready"] is False
    assert client.post("/api/setup", json={"username": ADMIN[0], "password": ADMIN[1]}).status_code == 200
    assert client.post("/api/setup", json={"username": "pirate", "password": "motdepasse-pirate"}).status_code == 409
    body = {"name": "Lab", "kind": "proxmox", "host": "127.0.0.1", "port": pve, "username": "portail@pve!pcm",
            "secret": "secret-de-test", "pool": "LAB"}
    r = client.post("/api/connections", json=body)
    assert r.status_code == 428, "le certificat inconnu doit être présenté à l'administrateur"
    r = client.post("/api/connections", json={**body, "fingerprint": r.json()["detail"]["fingerprint"]})
    assert r.status_code == 200 and "secret" not in r.json()
    client.post("/api/users", json={"username": USER[0], "password": USER[1], "quota_guests": 1})


def test_auth_and_csrf(client):
    as_(client, ADMIN)
    assert client.post("/api/refresh", headers={"X-PCM": "0"}).status_code == 403
    client.cookies.clear()
    assert client.get("/api/inventory").status_code == 401
    for _ in range(5):
        assert client.post("/api/login", json={"username": "bob", "password": "x"}).status_code == 401
    assert client.post("/api/login", json={"username": "bob", "password": "x"}).status_code == 429


def test_protected_guests(client):
    as_(client, ADMIN)
    t = {"connection_id": 1, "ref": "proxmox-01/lxc/116"}
    assert client.post("/api/guests/power", json={**t, "action": "stop"}).status_code == 423
    assert client.post("/api/guests/delete", json={**t, "confirm": "SUPERVISION01"}).status_code == 423
    assert client.post("/api/guests/snapshot/rollback", json={**t, "snapshot": "x"}).status_code == 423
    assert client.get("/api/guests/detail", params=t).json()["ips"] == ["192.0.2.20"]


def test_user_isolation(client):
    as_(client, USER)
    inv = client.get("/api/inventory").json()
    assert inv["guests"] == [] and inv["nodes"] == [] and "host" not in inv["connections"][0]
    t = {"connection_id": 1, "ref": "proxmox-01/lxc/116"}
    assert client.get("/api/trends").json()["guests"] == {}
    assert client.get("/api/guests/detail", params=t).status_code == 404
    assert client.post("/api/guests/console", json=t).status_code == 404
    for path in ("users", "audit", "connections", "backups", "insights", "alerts", "channels", "traits"):
        assert client.get(f"/api/{path}").status_code == 403, path


def test_self_service(client):
    as_(client, ADMIN)
    assert client.post("/api/offers", json={"name": "Petit Debian", "connection_id": 1, "spec": SPEC, "max_days": 7}).status_code == 200
    as_(client, USER)
    ask = {"offer_id": 1, "name": "vm-alice", "days": 7, "password": "motdepasse"}
    assert client.post("/api/requests", json={**ask, "days": 8}).status_code == 422
    assert client.post("/api/requests", json={**ask, "password": ""}).status_code == 422
    assert client.post("/api/requests", json={**ask, "name": "x,ip=1"}).status_code == 422
    assert client.post("/api/requests", json=ask).status_code == 200
    assert client.post("/api/requests/1/decision", json={"approve": True}).status_code == 403
    as_(client, ADMIN)
    assert client.post("/api/requests/1/decision", json={"approve": True}).status_code == 200
    assert client.post("/api/requests/1/decision", json={"approve": True}).status_code == 409
    r = client.get("/api/requests").json()[0]
    assert done(client, r["operation_id"])["status"] == "ok"
    r = client.get("/api/requests").json()[0]
    assert r["status"] == "ready" and "secret" not in r
    as_(client, USER)
    g, = client.get("/api/inventory").json()["guests"]
    assert (g["name"], g["status"], g["locked"], g["managed"]["owner"]) == ("vm-alice", "running", False, "alice")
    assert client.post("/api/requests", json={**ask, "name": "vm-bis"}).status_code == 409  # quota d'une machine
    t = {"connection_id": 1, "ref": g["ref"]}
    assert client.post("/api/guests/resize", json={**t, "cpus": 64, "mem_mb": 512}).status_code == 409
    assert client.post("/api/guests/delete", json={**t, "confirm": "vm-alice"}).status_code == 409  # encore allumée
    o = done(client, client.post("/api/guests/snapshot", json={**t, "name": "avant"}).json()["operation"])
    assert o["status"] == "ok"
    assert [s["name"] for s in client.get("/api/guests/detail", params=t).json()["snapshots"]] == ["avant"]


def test_policy_retention(client):
    as_(client, ADMIN)
    ref = "proxmox-01/lxc/111"
    done(client, client.post("/api/guests/snapshot", json={"connection_id": 1, "ref": ref, "name": "manuel"}).json()["operation"])
    client.post("/api/policies", json={"name": "Nuit", "connection_id": 1, "refs": [ref], "keep": 2})
    for _ in range(3):
        op, = client.post("/api/policies/1/run").json()["operations"]
        assert done(client, op)["status"] == "ok"
        time.sleep(1.1)
    names = [s["name"] for s in client.get("/api/guests/detail", params={"connection_id": 1, "ref": ref}).json()["snapshots"]]
    assert "manuel" in names and len(names) == 3, "la rétention ne touche jamais aux snapshots manuels"


def test_lease_and_alerts(client, monkeypatch):
    sent = []
    monkeypatch.setattr(collector, "notify", lambda *a: sent.append(a))
    with Session.begin() as s:
        m = s.query(Managed).filter_by(name="vm-alice").one()
        m.expires = now() - 1
        for r in s.query(Rule):
            r.minutes = 0
            r.threshold = 80 if r.metric == "mem" else r.threshold
    collector.tick()
    for _ in range(50):
        if core.guest(1, m.ref).status == "stopped":
            break
        time.sleep(0.1)
    assert core.guest(1, m.ref).status == "stopped", "fin de bail : arrêtée, pas supprimée"
    as_(client, USER)
    assert client.post("/api/guests/power", json={"connection_id": 1, "ref": m.ref, "action": "start"}).status_code == 409
    as_(client, ADMIN)
    a = client.get("/api/alerts").json()
    assert {x["target"] for x in a} == {"WAZUH01"}, "les VM vues côté hôte ne déclenchent pas d'alerte mémoire"
    with Session.begin() as s:
        s.query(Rule).filter_by(metric="mem").one().threshold = 99
    collector.evaluate()
    assert client.get("/api/alerts").json()[0]["resolved"]
    assert any("Bail" in x[0] for x in sent) and any("🟢" in x[0] for x in sent)


def test_insights_history_metrics(client):
    as_(client, ADMIN)
    h = client.get("/api/history", params={"connection_id": 1, "ref": "proxmox-01/lxc/117", "hours": 24}).json()
    assert len(h) > 50, "l'historique Proxmox est repris au premier branchement"
    with Session.begin() as s:
        s.query(Sample).filter_by(ref="proxmox-01/lxc/121").delete()
        for i in range(120):
            s.add(Sample(connection_id=1, ref="proxmox-01/lxc/121", ts=now() - i * 60, cpu=0.5, mem=20, disk=30))
    tips = {(t["name"], t["kind"]) for t in client.get("/api/insights").json()["tips"]}
    assert {("BASTION01", "idle"), ("BASTION01", "oversized"), ("vm-alice", "stopped")} <= tips
    h = client.get("/api/history", params={"connection_id": 1, "ref": "proxmox-01/lxc/121", "hours": 24}).json()
    assert h and all(0 < p["cpu"] < 5 for p in h)
    assert client.get("/metrics").status_code == 404
    m = client.get("/metrics", headers={"Authorization": "Bearer jeton"}).text
    assert 'pcm_guest_running{connection="Lab",kind="proxmox",name="WAZUH01"' in m


def test_trends_traits_cost(client):
    as_(client, ADMIN)
    t = client.get("/api/trends").json()
    row = t["guests"]["1|proxmox-01/lxc/117"]
    assert len(row["cpu"]) == len(row["mem"]) == 48 and sum(v is not None for v in row["cpu"]) > 40
    tr = client.get("/api/traits").json()
    assert tr["1|proxmox-01/lxc/116"]["networks"] == ["LAB"] and len(tr) >= 10
    assert client.get("/api/offers").json()[0]["cost"] is None, "aucun coût sans tarif saisi"
    client.put("/api/price", json={"cpu": 2, "ram": 1, "disk": 0.5})
    assert client.get("/api/offers").json()[0]["cost"] == 4.5
    as_(client, USER)
    assert set(client.get("/api/trends").json()["guests"]) <= {f"1|{g['ref']}" for g in client.get("/api/inventory").json()["guests"]}


def test_console_relay(client):
    as_(client, ADMIN)
    t = {"connection_id": 1, "ref": "proxmox-01/lxc/111"}
    k = client.post("/api/guests/console", json=t).json()
    head = {"origin": "http://testserver", "cookie": "; ".join(f"{a}={b}" for a, b in client.cookies.items())}
    with client.websocket_connect(f"/api/console/{k['id']}", subprotocols=["binary"], headers=head) as ws:
        assert ws.receive_bytes() == b"RFB 003.008\n"
        ws.send_bytes(b"ok")
        assert ws.receive_bytes() == b"recu:ok"
    k = client.post("/api/guests/console", json=t).json()
    for h in ({**head, "origin": "http://pirate.example"}, head):  # autre site, puis ticket déjà consommé
        with pytest.raises(WebSocketDisconnect), client.websocket_connect(f"/api/console/{k['id']}", headers=h):
            pass


def test_delete_and_reused_id(client):
    import pve_replay
    as_(client, ADMIN)
    g = next(g for g in client.get("/api/inventory").json()["guests"] if g["name"] == "vm-alice")
    # Identifiant réattribué à une autre machine hors du portail : elle doit redevenir protégée.
    vmid = int(g["ref"].split("/")[-1])
    pve_replay.vms[vmid]["name"] = "autre"
    pve_replay.cache["t"] = 0
    client.post("/api/refresh")
    t = {"connection_id": 1, "ref": g["ref"]}
    assert client.post("/api/guests/delete", json={**t, "confirm": "autre"}).status_code == 423
    pve_replay.vms[vmid]["name"] = "vm-alice"
    pve_replay.cache["t"] = 0
    assert client.post("/api/guests/delete", json={**t, "confirm": "non"}).status_code == 409
    assert done(client, client.post("/api/guests/delete", json={**t, "confirm": "vm-alice"}).json()["operation"])["status"] == "ok"
    with Session() as s:
        assert s.query(Managed).count() == 0 and s.query(Operation).filter_by(status="running").count() == 0
