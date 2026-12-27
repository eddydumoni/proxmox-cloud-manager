import os
import ssl
import subprocess
import time

import pytest

from app.providers import CertificateError, ProviderError, make
from app.providers.base import check_tls


def pem(port):
    return ssl.get_server_certificate(("127.0.0.1", port))


def steps():
    seen = []
    return seen, lambda m, ref=None: seen.append(ref)


def cycle(p, spec):
    """Même parcours pour tous les hyperviseurs : créer, démarrer, snapshot, retour arrière, modifier, arrêter, supprimer."""
    seen, step = steps()
    ref = p.create(spec, step)
    assert ref in seen, "l'identifiant doit être annoncé pendant la création"
    get = lambda: next(g for g in p.inventory().guests if g.ref == ref)  # noqa: E731
    assert (get().name, get().status) == (spec["name"], "running")
    p.wait(p.snapshot_create(ref, "avant", "essai"))
    s, = p.snapshots(ref)
    assert s["name"] == "avant"
    p.wait(p.snapshot_rollback(ref, s["id"]))
    if get().status == "running":
        p.wait(p.power(ref, "stop"))
    assert get().status == "stopped"
    p.wait(p.resize(ref, 2, 1024))
    assert (get().cpus, get().mem_total) == (2, 1024 * 2**20)
    p.wait(p.snapshot_delete(ref, s["id"]))
    assert p.snapshots(ref) == []
    p.wait(p.delete(ref))
    assert ref not in {g.ref for g in p.inventory().guests}


# ------------------------------------------------------------------ Proxmox
@pytest.fixture()
def px(pve):
    import pve_replay
    pve_replay.reset()
    return make("proxmox", host="127.0.0.1", port=pve, username="portail@pve!pcm", secret="secret-de-test", cert_pem=pem(pve), pool="LAB")


def test_certificate_must_be_approved(pve, ahv):
    with pytest.raises(CertificateError) as e:
        check_tls("127.0.0.1", pve, None)
    check_tls("127.0.0.1", pve, e.value.pem)
    with pytest.raises(CertificateError):  # certificat d'un autre serveur
        check_tls("127.0.0.1", ahv, e.value.pem)


def test_proxmox_inventory(px):
    inv = px.inventory()
    g = {x.name: x for x in inv.guests}
    assert len(g) == 10
    assert g["K3S01"].mem_host_view and not g["WAZUH01"].mem_host_view
    assert inv.nodes[0].cpu is None, "sans Sys.Audit, la charge du nœud est inconnue et ne doit pas valoir 0"
    assert px.detail(g["SUPERVISION01"].ref)["ips"] == ["192.0.2.20"], "les interfaces Docker sont ignorées"
    assert px.traits(g["SUPERVISION01"].ref)["networks"] == ["LAB"]


def test_proxmox_cycle_ct(px):
    import pve_replay
    cycle(px, dict(type="ct", node="proxmox-01", name="essai-ct", image="ISO:vztmpl/debian-13-standard_13.6-1_amd64.tar.zst",
                   storage="local-lvm", network="LAB", cpus=1, mem_mb=256, disk_gb=2, ip="manual", password="motdepasse", start=True))
    f = pve_replay.created[-1]
    assert f["net0"] == "name=eth0,bridge=LAB,ip=manual" and f["rootfs"] == "local-lvm:2" and f["pool"] == "LAB"


def test_proxmox_cycle_vm(px):
    cycle(px, dict(type="vm", node="proxmox-01", name="essai-vm", image="ISO:iso/debian-13.4.0-amd64-netinst.iso", storage="local-lvm",
                   network="LAB", cpus=1, mem_mb=512, disk_gb=4, start=True))


def test_proxmox_errors(px):
    px.pool = None
    with pytest.raises(ProviderError, match="403"):
        px.create(dict(type="vm", node="proxmox-01", name="x", storage="local-lvm", network="LAB", cpus=1, mem_mb=512, disk_gb=4), lambda *_: 0)
    with pytest.raises(ProviderError, match="invalide"):
        px.power("proxmox-01/lxc/111/../../access", "stop")
    with pytest.raises(ProviderError, match="no such snapshot"):
        px.wait(px.snapshot_rollback("proxmox-01/lxc/111", "absent"))


# ------------------------------------------------------------------ Nutanix (imitation)
def test_nutanix_cycle(ahv):
    p = make("nutanix", host="127.0.0.1", port=ahv, username="admin", secret="secret", cert_pem=pem(ahv))
    g, = p.inventory().guests
    assert g.cpu == 5.3 and g.mem_used is None, "-1 signifie inconnu chez Nutanix"
    assert p.traits(g.ref)["networks"] == ["VLAN10"]
    o = p.options()["nodes"][0]
    cycle(p, dict(type="vm", node="", name="essai-ahv", image=o["images"][0]["id"], storage=o["storages"][0]["id"],
                  network=o["networks"][0]["id"], cpus=1, mem_mb=512, disk_gb=4, start=True))


# ------------------------------------------------------------------ VMware (vcsim, simulateur officiel de govmomi)
VCSIM = os.getenv("VCSIM", "/tmp/vcsim/vcsim")


@pytest.mark.skipif(not os.path.exists(VCSIM), reason="vcsim absent")
@pytest.mark.parametrize("mode,port", [("vcenter", 18989), ("esxi", 18990)])
def test_vmware_cycle(mode, port):
    proc = subprocess.Popen([VCSIM, "-l", f"127.0.0.1:{port}", *(["-esx"] if mode == "esxi" else [])],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(50):
            try:
                crt = pem(port)
                break
            except OSError:
                time.sleep(0.2)
        p = make("vmware", host="127.0.0.1", port=port, username="user", secret="pass", cert_pem=crt)
        assert ("clone" in p.features) == (mode == "vcenter")
        inv = p.inventory()
        assert inv.guests and inv.nodes and inv.storages
        assert inv.guests[0].node in {n.name for n in inv.nodes}
        assert p.traits(inv.guests[0].ref)["networks"]
        o = p.options()["nodes"][0]
        cycle(p, dict(type="vm", node=o["id"], name="essai-vmw", image="", storage=o["storages"][0]["id"],
                      network=o["networks"][0]["id"], cpus=1, mem_mb=512, disk_gb=4, start=True))
        if mode == "vcenter":
            assert p.clone(inv.guests[0].ref, "copie", lambda *_: 0) in {g.ref for g in p.inventory().guests}
        p.close()
    finally:
        proc.kill()
