"""Serveur de rejeu Proxmox VE, réservé aux tests.

Les réponses reprennent la forme exacte de celles d'un Proxmox VE 9.2 réel avec un compte limité à un pool
(pas de Sys.Audit, aucun stockage de sauvegarde). Adresses et empreintes remplacées par des valeurs fictives.
"""
import json
import time
from pathlib import Path

from fastapi import FastAPI, Request, WebSocket
from fastapi.responses import JSONResponse

GO = 2**30
NODE, POOL, TOKEN = "proxmox-01", "LAB", "PVEAPIToken=portail@pve!pcm=secret-de-test"
# vmid, nom, type, mémoire max, mémoire utilisée, disque max, disque utilisé, cpu, durée
GUESTS = [
    (111, "ADMIN01", "lxc", 671088640, 249683968, 16729894912, 3295993856, .0028, 142352),
    (112, "FW-OPNSENSE", "qemu", 2147483648, 2230874112, 21474836480, 0, .0222, 125955),
    (114, "KALI01", "qemu", 1073741824, 1144532992, 32212254720, 0, .0104, 139617),
    (115, "SRV-AD01", "qemu", 2684354560, 3239661568, 42949672960, 0, .0113, 139832),
    (116, "SUPERVISION01", "lxc", 3489660928, 1832140800, 41956900864, 12790251520, .0351, 143921),
    (117, "WAZUH01", "lxc", 2818572288, 2397446144, 41956900864, 8571363328, .048, 143918),
    (118, "GRAYLOG01", "lxc", 3221225472, 2484092928, 31526391808, 6987640832, .0227, 94753),
    (119, "DEVOPS01", "lxc", 4294967296, 2936229888, 41956900864, 8359038976, .0393, 94613),
    (120, "K3S01", "qemu", 4294967296, 4374425600, 42949672960, 0, .0834, 136080),
    (121, "BASTION01", "lxc", 1073741824, 502083584, 16729894912, 4952358912, .0179, 133104),
]
IMAGES = {"iso": ["debian-13.4.0-amd64-netinst.iso", "OPNsense-26.7-dvd-amd64.iso", "kali-linux-2025.2-installer-amd64.iso"],
          "vztmpl": ["debian-13-standard_13.6-1_amd64.tar.zst", "rockylinux-10-default_20251001_amd64.tar.xz",
                     "ubuntu-26.04-standard_26.04-1_amd64.tar.zst"]}

# Mesures réelles d'une journée (une sur 24 minutes) : « processeur en millièmes / mémoire en % »
MEASURES = json.loads((Path(__file__).parent / "mesures.json").read_text())

app = FastAPI()
vms, snaps, tasks = {}, {}, {}
cache = {"t": 0.0, "v": []}


def reset():
    cache["t"] = 0
    vms.clear(), snaps.clear(), tasks.clear()
    for i, n, t, mm, m, dm, d, c, u in GUESTS:
        vms[i] = dict(vmid=i, name=n, type=t, maxmem=mm, mem=m, memhost=m if t == "qemu" else 0, maxdisk=dm, disk=d, cpu=c,
                      uptime=u, maxcpu=2, status="running", pool=POOL, id=f"{t}/{i}", node=NODE, template=0)
        snaps[i] = []


reset()


def data(x):
    return {"data": x}


def fail(code, reason, **errors):
    return JSONResponse({"data": None, "errors": errors or None}, code)


def task(kind, vmid, status="OK"):
    upid = f"UPID:{NODE}:{len(tasks):08X}:0EA13324:{int(time.time()):X}:{kind}:{vmid}:portail@pve!pcm:"
    tasks[upid] = (time.time() + 0.3, status)
    return data(upid)


@app.middleware("http")
async def auth(r: Request, nxt):
    if r.headers.get("authorization") != TOKEN:
        return fail(401, "invalid token value!")
    return await nxt(r)


P = "/api2/json"


@app.get(P + "/version")
def version(): return data({"version": "9.2.21", "release": "9.2", "repoid": "test"})


@app.get(P + "/access/permissions")
def perms():
    return data({"/pool/LAB": {p: 1 for p in ("VM.Audit", "VM.PowerMgmt", "VM.Snapshot", "VM.Allocate", "VM.Console")},
                 "/storage/local-lvm": {"Datastore.AllocateSpace": 1}})


@app.get(P + "/cluster/resources")
def resources():
    # Comme sur un vrai Proxmox, cette liste a quelques secondes de retard sur les actions.
    if time.time() - cache["t"] > 4:
        cache.update(t=time.time(), v=[dict(v) for v in vms.values()])
    st = [{"type": "storage", "storage": s, "node": NODE, "id": f"storage/{NODE}/{s}", "status": "available", "shared": sh,
           "plugintype": k, "content": c, "disk": d, "maxdisk": m} for s, sh, k, c, d, m in (
        ("local-lvm", 0, "lvmthin", "rootdir,images", 166634318305, 3911603716096),
        ("ISO", 1, "nfs", "vztmpl,iso", 2363643396096, 9205573484544))]
    return data([{"type": "pool", "pool": POOL, "id": "/pool/LAB"}, *cache["v"],
                 {"type": "node", "node": NODE, "id": f"node/{NODE}", "status": "online", "level": ""}, *st])


@app.get(P + "/cluster/nextid")
def nextid(): return data(str(next(i for i in range(100, 999) if i not in vms and i > 121)))


@app.get(P + "/pools")
def pools(): return data([{"poolid": POOL}])


@app.get(P + "/nodes")
def nodes(): return data([{"type": "node", "node": NODE, "status": "online", "level": ""}])


@app.get(P + "/nodes/{n}/storage")
def storage(n: str, content: str = ""):
    s = [{"storage": "ISO", "type": "nfs", "content": "iso,vztmpl", "active": 1, "shared": 1, "avail": 6841376440320},
         {"storage": "local-lvm", "type": "lvmthin", "content": "images,rootdir", "active": 1, "shared": 0, "avail": 3744969397791}]
    return data([x for x in s if content in x["content"]])


@app.get(P + "/nodes/{n}/storage/{s}/content")
def content(n: str, s: str, content: str):
    return data([{"volid": f"ISO:{content}/{i}", "content": content, "size": 1} for i in IMAGES.get(content, [])])


@app.get(P + "/nodes/{n}/network")
def network(n: str):
    return data([{"iface": "LAB", "type": "bridge", "bridge_ports": "", "active": 1},
                 {"iface": "LAN", "type": "bridge", "bridge_ports": "bond0.2", "active": 1}])


@app.get(P + "/nodes/{n}/tasks/{upid}/status")
def task_status(n: str, upid: str):
    end, st = tasks[upid]
    return data({"status": "running"} if time.time() < end else {"status": "stopped", "exitstatus": st})


ALLOWED = {
    "lxc": {"vmid", "memory", "cores", "pool", "description", "hostname", "ostemplate", "rootfs", "net0", "unprivileged", "swap",
            "features", "password", "ssh-public-keys"},
    "qemu": {"vmid", "memory", "cores", "pool", "description", "name", "ostype", "scsihw", "scsi0", "ide2", "net0", "cpu", "agent", "boot"}}
created = []  # derniers paramètres reçus, relus par les tests


@app.post(P + "/nodes/{n}/{t}")
async def create(n: str, t: str, r: Request):
    f = dict(await r.form())
    created.append(f)
    if bad := set(f) - ALLOWED[t]:
        return fail(400, "Parameter verification failed.", **{b: "property is not defined in schema" for b in bad})
    if f.get("pool") != POOL:
        return fail(403, "Permission check failed (/vms, VM.Allocate)")
    i = int(f["vmid"])
    gb = int((f.get("rootfs") or f["scsi0"]).split(",")[0].split(":")[1])
    vms[i] = dict(vmid=i, name=f.get("hostname") or f["name"], type=t, maxmem=int(f["memory"]) * 2**20, mem=0, memhost=0,
                  maxdisk=gb * GO, disk=0, cpu=0, uptime=0, maxcpu=int(f["cores"]), status="stopped", pool=POOL, id=f"{t}/{i}",
                  node=NODE, template=0)
    snaps[i] = []
    return task("vzcreate" if t == "lxc" else "qmcreate", i)


@app.get(P + "/nodes/{n}/{t}/{i}/config")
def config(n: str, t: str, i: int):
    v = vms[i]
    disk = {"rootfs" if t == "lxc" else "scsi0": f"local-lvm:vm-{i}-disk-0,size={v['maxdisk'] // GO}G"}
    return data({"ostype": "debian" if t == "lxc" else "l26", "cores": v["maxcpu"], "memory": v["maxmem"] // 2**20, "onboot": 1, **disk,
                 "net0": "name=eth0,bridge=LAB,hwaddr=BC:24:11:00:00:01,ip=192.0.2.20/24,type=veth"})


@app.put(P + "/nodes/{n}/{t}/{i}/config")
async def set_config(n: str, t: str, i: int, r: Request):
    f = await r.form()
    vms[i].update(maxcpu=int(f["cores"]), maxmem=int(f["memory"]) * 2**20)
    return data(None)


@app.get(P + "/nodes/{n}/{t}/{i}/status/current")
def current(n: str, t: str, i: int):
    if i not in vms:
        return fail(500, f"Configuration file 'nodes/{n}/{t}/{i}.conf' does not exist")
    return data({k: v for k, v in vms[i].items() if k not in ("node", "pool", "id", "maxcpu")} | {"cpus": vms[i]["maxcpu"]})


@app.get(P + "/nodes/{n}/{t}/{i}/interfaces")
def interfaces(n: str, t: str, i: int):
    return data([{"name": "lo", "inet": "127.0.0.1/8"}, {"name": "eth0", "inet": f"192.0.2.{i - 96}/24"},
                 {"name": "docker0", "inet": "172.17.0.1/16"}])


@app.get(P + "/nodes/{n}/{t}/{i}/agent/network-get-interfaces")
def agent(n: str, t: str, i: int):
    return data({"result": [{"name": "ens18", "ip-addresses": [{"ip-address-type": "ipv4", "ip-address": f"192.0.2.{i - 80}"}]}]})


@app.get(P + "/nodes/{n}/{t}/{i}/rrddata")
def rrd(n: str, t: str, i: int):
    v, t0, out = vms[i], int(time.time()) - 86400, []
    for k, m in enumerate(MEASURES.get(str(i), "").split()):
        cpu, _, mem = m.partition("/")
        used = v["maxmem"] * int(mem) / 100 if mem else v["mem"]
        out.append({"time": t0 + k * 1440, "cpu": int(cpu) / 1000, "maxmem": v["maxmem"], "mem": used,
                    "maxdisk": v["maxdisk"], "disk": v["disk"], **({"memhost": used} if t == "qemu" else {})})
    return data(out)


@app.post(P + "/nodes/{n}/{t}/{i}/status/{a}")
def power(n: str, t: str, i: int, a: str):
    v = vms[i]
    run = a in ("start", "reboot")
    v.update(status="running" if run else "stopped", cpu=.004 if run else 0, uptime=5 if run else 0,
             mem=v["maxmem"] // 8 if run else 0)
    return task("vz" + a, i)


@app.get(P + "/nodes/{n}/{t}/{i}/snapshot")
def snap_list(n: str, t: str, i: int):
    return data([*snaps[i], {"name": "current", "description": "You are here!", "running": 1}])


@app.post(P + "/nodes/{n}/{t}/{i}/snapshot")
async def snap_add(n: str, t: str, i: int, r: Request):
    f = await r.form()
    snaps[i].append({"name": f["snapname"], "description": f.get("description", "") + "\n", "snaptime": int(time.time())})
    return task("vzsnapshot", i)


@app.post(P + "/nodes/{n}/{t}/{i}/snapshot/{s}/rollback")
def snap_back(n: str, t: str, i: int, s: str): return task("vzrollback", i, "OK" if any(x["name"] == s for x in snaps[i]) else "no such snapshot")


@app.delete(P + "/nodes/{n}/{t}/{i}/snapshot/{s}")
def snap_del(n: str, t: str, i: int, s: str):
    snaps[i] = [x for x in snaps[i] if x["name"] != s]
    return task("vzdelsnapshot", i)


@app.delete(P + "/nodes/{n}/{t}/{i}")
def remove(n: str, t: str, i: int):
    vms.pop(i)
    return task("vzdestroy", i)


@app.post(P + "/nodes/{n}/{t}/{i}/vncproxy")
def vncproxy(n: str, t: str, i: int): return data({"ticket": "PVEVNC:6B30::a+b/c==", "port": "5900", "user": "portail@pve!pcm"})


@app.websocket(P + "/nodes/{n}/{t}/{i}/vncwebsocket")
async def vncwebsocket(ws: WebSocket, n: str, t: str, i: int, port: str, vncticket: str):
    if ws.headers.get("authorization") != TOKEN or vncticket != "PVEVNC:6B30::a+b/c==":
        return await ws.close(4401)
    await ws.accept(subprotocol="binary")
    await ws.send_bytes(b"RFB 003.008\n")
    await ws.send_bytes(b"recu:" + await ws.receive_bytes())
