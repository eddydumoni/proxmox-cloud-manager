"""Proxmox VE (8 et 9) par son API REST, avec un jeton API."""
import re
import time
from urllib.parse import quote

import httpx

from .base import Guest, Inventory, Node, Provider, ProviderError, Storage, tls_context

POWER = {"start": "start", "stop": "stop", "shutdown": "shutdown", "reboot": "reboot"}


class Proxmox(Provider):
    kind = "proxmox"
    features = {"ct", "vm", "clone", "snapshots", "backups", "migrate", "console", "resize"}

    def __init__(self, *a, **kw):
        super().__init__(*a, **kw)
        self.http = httpx.Client(
            base_url=f"https://{self.host}:{self.port}/api2/json",
            verify=tls_context(self.cert_pem),
            timeout=30, trust_env=False,
            headers={"Authorization": f"PVEAPIToken={self.username}={self.secret}"},
        )
        self.touched: dict[str, float] = {}  # machines modifiées récemment

    def close(self):
        self.http.close()

    # -- transport -----------------------------------------------------------
    def call(self, method, path, **data):
        data = {k: v for k, v in data.items() if v is not None and v != ""}
        m = re.match(r"/nodes/([^/]+/(?:qemu|lxc)/\d+)", path)
        if m and method != "GET" and not path.endswith("vncproxy"):
            self.touched[m[1]] = time.time()
        try:
            r = self.http.request(method, path, **({"params": data} if method in ("GET", "DELETE") else {"data": data}))
        except httpx.HTTPError as e:
            raise ProviderError(f"Proxmox injoignable : {e}") from e
        if r.status_code >= 400:
            try:
                errs = r.json().get("errors") or {}
            except ValueError:
                errs = {}
            detail = " ; ".join(f"{k} : {str(v).strip()}" for k, v in errs.items())
            reason = r.reason_phrase or "erreur"
            if r.status_code == 401:
                reason = "jeton API refusé"
            raise ProviderError(f"Proxmox {r.status_code} : {reason}{' (' + detail + ')' if detail else ''}")
        return r.json().get("data")

    def try_get(self, path, default=None, **data):
        """Lecture facultative : un droit manquant ne doit pas casser l'écran."""
        try:
            return self.call("GET", path, **data)
        except ProviderError:
            return default

    @staticmethod
    def path(ref):
        if not re.fullmatch(r"[A-Za-z0-9.-]+/(qemu|lxc)/\d+", ref):
            raise ProviderError("Référence de machine invalide.")
        return "/nodes/" + ref

    # -- lecture -------------------------------------------------------------
    def test(self):
        v = self.call("GET", "/version")
        perms = self.call("GET", "/access/permissions") or {}
        privs = {p for d in perms.values() for p in d}
        missing = [p for p in ("VM.Audit", "VM.PowerMgmt", "VM.Snapshot", "VM.Allocate", "Datastore.AllocateSpace")
                   if p not in privs]
        return {"product": "Proxmox VE", "version": v["version"], "missing": missing}

    def inventory(self):
        nodes, guests, stores = [], [], []
        for r in self.call("GET", "/cluster/resources") or []:
            t = r["type"]
            if t == "node":
                full = "maxmem" in r  # absent sans le droit Sys.Audit
                nodes.append(Node(r["node"], r["node"], r.get("status", "unknown"), r.get("maxcpu"),
                                  round(r["cpu"] * 100, 2) if full and "cpu" in r else None,
                                  r.get("maxmem"), r.get("mem") if full else None))
            elif t in ("qemu", "lxc"):
                guests.append(self.guest(r))
            elif t == "storage" and r.get("status") == "available":
                stores.append(Storage(r["id"].removeprefix("storage/"), r["storage"], r["node"],
                                      r.get("plugintype", ""), r.get("maxdisk") or 0, r.get("disk") or 0,
                                      bool(r.get("shared")), r.get("content", "")))
        return Inventory(nodes, self.fresh(guests), stores)

    @staticmethod
    def guest(r):
        run, qemu, mem = r.get("status") == "running", r["type"] == "qemu", r.get("mem")
        # Sans pilote de ballooning, PVE renvoie la mémoire du processus côté hôte.
        host_view = qemu and run and mem is not None and mem == r.get("memhost")
        return Guest(
            ref=f"{r['node']}/{r['id']}", name=r.get("name") or str(r["vmid"]), type="vm" if qemu else "ct",
            status="running" if run else r.get("status", "stopped"), node=r["node"], cpus=int(r.get("maxcpu") or 0),
            cpu=round((r.get("cpu") or 0) * 100, 2) if run else None, mem_total=r.get("maxmem") or 0,
            mem_used=mem if run else None, mem_host_view=host_view, disk_total=r.get("maxdisk") or 0,
            disk_used=r.get("disk") if not qemu and run else None, uptime=r.get("uptime") or 0,
            tags=[x for x in re.split("[;, ]", r.get("tags") or "") if x], pool=r.get("pool") or "",
            template=bool(r.get("template")))

    def fresh(self, guests):
        """/cluster/resources a quelques secondes de retard : l'état des machines tout juste modifiées est relu à la source."""
        self.touched = {r: t for r, t in self.touched.items() if t > time.time() - 60}
        by_ref = {g.ref: g for g in guests}
        for ref in self.touched:
            node, kind, vmid = ref.split("/")
            cur = self.try_get(self.path(ref) + "/status/current")
            if not cur:
                by_ref.pop(ref, None)  # supprimée
                continue
            old = by_ref.get(ref)
            by_ref[ref] = self.guest({**cur, "maxcpu": cur.get("cpus"), "node": node, "type": kind, "vmid": vmid,
                                      "id": f"{kind}/{vmid}", "pool": old.pool if old else self.pool})
        return list(by_ref.values())

    def detail(self, ref):
        p = self.path(ref)
        cfg = self.try_get(p + "/config", {}) or {}
        disks = [{"name": k, "value": str(v)} for k, v in sorted(cfg.items())
                 if re.fullmatch(r"(scsi|virtio|sata|ide|mp)\d+|rootfs", k)]
        nets = [{"name": k, "value": str(v)} for k, v in sorted(cfg.items()) if re.fullmatch(r"net\d+", k)]
        ips = []
        if "/lxc/" in ref:
            for i in self.try_get(p + "/interfaces", []) or []:
                ips += [(i["name"], a) for a in [i.get("inet", "").split("/")[0]] if a]
        else:
            got = self.try_get(p + "/agent/network-get-interfaces", {}) or {}
            for i in got.get("result", []) or []:
                ips += [(i["name"], a["ip-address"]) for a in i.get("ip-addresses", [])
                        if a["ip-address-type"] == "ipv4"]
        virtual = re.compile(r"^(lo|docker|br-|veth|cni|flannel|cali|vxlan)")
        return {"os": cfg.get("ostype", ""), "onboot": bool(cfg.get("onboot")), "disks": disks, "networks": nets,
                "description": cfg.get("description", ""),
                "ips": [a for n, a in ips if not virtual.match(n)]}

    def traits(self, ref):
        cfg = self.call("GET", self.path(ref) + "/config") or {}
        nets = [re.search(r"(?:^|,)bridge=([^,]+)", str(v)) for k, v in sorted(cfg.items()) if re.fullmatch(r"net\d+", k)]
        return {"os": cfg.get("ostype", ""), "networks": list(dict.fromkeys(m[1] for m in nets if m))}

    def history(self, ref):
        """Historique tenu par Proxmox, repris au premier branchement."""
        def rate(a, b):
            return round(a / b * 100, 2) if a is not None and b else None
        return [{"t": int(r["time"]), "cpu": round(r["cpu"] * 100, 2),
                 "mem": None if "/qemu/" in ref and r.get("mem") == r.get("memhost") else rate(r.get("mem"), r.get("maxmem")),
                 "disk": rate(r.get("disk"), r.get("maxdisk")) if "/lxc/" in ref else None}
                for r in self.try_get(self.path(ref) + "/rrddata", [], timeframe="day") or [] if r.get("cpu") is not None]

    def options(self):
        """Ce que ce jeton a réellement le droit d'utiliser pour créer une machine."""
        out = {"nodes": [], "pools": [p["poolid"] for p in self.try_get("/pools", []) or []]}
        for n in self.call("GET", "/nodes"):
            if n.get("status") != "online":
                continue
            node = n["node"]
            stores = self.try_get(f"/nodes/{node}/storage", []) or []
            images = []
            for s in stores:
                if not s.get("active"):
                    continue
                for c in ("iso", "vztmpl"):
                    if c in s.get("content", ""):
                        images += [{"id": i["volid"], "name": i["volid"].split("/")[-1],
                                    "for": "vm" if c == "iso" else "ct"}
                                   for i in self.try_get(f"/nodes/{node}/storage/{s['storage']}/content", [], content=c)
                                   or []]
            nets = self.try_get(f"/nodes/{node}/network", [], type="any_bridge") or []
            out["nodes"].append({
                "id": node, "name": node, "images": images,
                "storages": [{"id": s["storage"], "free": s.get("avail", 0),
                              "for": [k for k, c in (("vm", "images"), ("ct", "rootdir")) if c in s.get("content", "")]}
                             for s in stores if s.get("active")],
                "networks": [{"id": i["iface"], "name": i["iface"],
                              "external": bool(i.get("bridge_ports"))} for i in nets]})
        out["templates"] = [{"id": g.ref, "name": g.name, "node": g.node}
                            for g in self.inventory().guests if g.template]
        return out

    # -- actions -------------------------------------------------------------
    def create(self, spec, step):
        node = spec["node"]
        if spec["type"] == "clone":
            return self.clone(spec["image"], spec["name"], step, spec)
        vmid = int(self.call("GET", "/cluster/nextid"))
        ref = f"{node}/{'lxc' if spec['type'] == 'ct' else 'qemu'}/{vmid}"
        step(f"Création de la machine {vmid}", ref)
        self.touched[ref] = time.time()
        common = dict(vmid=vmid, memory=spec["mem_mb"], cores=spec["cpus"], pool=self.pool,
                      description="Créée par Proxmox Cloud Manager", tags=None)
        if spec["type"] == "ct":
            ip = spec.get("ip") or "dhcp"
            net = f"name=eth0,bridge={spec['network']},ip={ip}"
            if spec.get("gateway") and ip not in ("dhcp", "manual"):
                net += f",gw={spec['gateway']}"
            if ip == "manual":
                net = f"name=eth0,bridge={spec['network']},ip=manual"
            task = self.call("POST", f"/nodes/{node}/lxc", **common, hostname=spec["name"], ostemplate=spec["image"],
                             rootfs=f"{spec['storage']}:{spec['disk_gb']}", net0=net, unprivileged=1, swap=256,
                             features="nesting=1", password=spec.get("password"),
                             **{"ssh-public-keys": spec.get("ssh_key")})
        else:
            iso = f"{spec['image']},media=cdrom" if spec.get("image") else None
            task = self.call("POST", f"/nodes/{node}/qemu", **common, name=spec["name"], ostype=spec.get("os") or "l26",
                             scsihw="virtio-scsi-single", scsi0=f"{spec['storage']}:{spec['disk_gb']},iothread=1",
                             ide2=iso, net0=f"virtio,bridge={spec['network']}", cpu="x86-64-v2-AES", agent="enabled=1",
                             boot="order=scsi0;ide2" if iso else "order=scsi0")
        self.wait(task)
        if spec.get("start"):
            step("Démarrage", ref)
            self.wait(self.power(ref, "start"))
        return ref

    def clone(self, ref, name, step, spec=None):
        p = self.path(ref)
        node, kind, _ = ref.split("/")
        vmid = int(self.call("GET", "/cluster/nextid"))
        new = f"{node}/{kind}/{vmid}"
        step(f"Clonage vers {vmid}", new)
        self.touched[new] = time.time()
        self.wait(self.call("POST", p + "/clone", newid=vmid, full=1, pool=self.pool,
                            **{"name" if kind == "qemu" else "hostname": name}))
        if spec:
            step("Application des ressources", new)
            self.resize(new, spec["cpus"], spec["mem_mb"])
            if spec.get("start"):
                self.wait(self.power(new, "start"))
        return new

    def power(self, ref, action):
        return self.call("POST", f"{self.path(ref)}/status/{POWER[action]}")

    def resize(self, ref, cpus, mem_mb):
        return self.call("PUT", self.path(ref) + "/config", cores=cpus, memory=mem_mb) or ""

    def delete(self, ref):
        return self.call("DELETE", self.path(ref), purge=1)

    def migrate(self, ref, target):
        run = self.call("GET", self.path(ref) + "/status/current")["status"] == "running"
        ct = "/lxc/" in ref
        return self.call("POST", self.path(ref) + "/migrate", target=target,
                         **({"restart": 1} if ct else {"online": 1, "with-local-disks": 1}) if run else {})

    def snapshots(self, ref):
        return [{"id": s["name"], "name": s["name"], "description": (s.get("description") or "").strip(),
                 "created": s.get("snaptime"), "parent": s.get("parent")}
                for s in self.call("GET", self.path(ref) + "/snapshot") if s["name"] != "current"]

    def snapshot_create(self, ref, name, description):
        return self.call("POST", self.path(ref) + "/snapshot", snapname=name, description=description)

    def snapshot_rollback(self, ref, snap):
        return self.call("POST", f"{self.path(ref)}/snapshot/{quote(snap, safe='')}/rollback")

    def snapshot_delete(self, ref, snap):
        return self.call("DELETE", f"{self.path(ref)}/snapshot/{quote(snap, safe='')}")

    def backups(self):
        items, stores, seen = [], [], set()
        for n in self.call("GET", "/nodes"):
            for s in self.try_get(f"/nodes/{n['node']}/storage", [], content="backup") or []:
                if not s.get("active") or (s.get("shared") and s["storage"] in seen):
                    continue
                seen.add(s["storage"])
                stores.append({"id": s["storage"], "node": n["node"], "kind": s["type"],
                               "total": s.get("total", 0), "used": s.get("used", 0)})
                for b in self.try_get(f"/nodes/{n['node']}/storage/{s['storage']}/content", [], content="backup") or []:
                    items.append({"id": b["volid"], "vmid": b.get("vmid"), "created": b.get("ctime"),
                                  "size": b.get("size", 0), "storage": s["storage"],
                                  "verified": (b.get("verification") or {}).get("state")})
        return {"supported": True, "storages": stores, "items": sorted(items, key=lambda b: -(b["created"] or 0))}

    def backup(self, ref, storage):
        self.path(ref)
        node, _, vmid = ref.split("/")
        return self.call("POST", f"/nodes/{node}/vzdump", vmid=vmid, storage=storage, mode="snapshot", compress="zstd")

    def console(self, ref):
        """Ticket VNC à usage unique et adresse du WebSocket correspondant."""
        d = self.call("POST", self.path(ref) + "/vncproxy", websocket=1)
        url = (f"wss://{self.host}:{self.port}/api2/json{self.path(ref)}/vncwebsocket"
               f"?port={d['port']}&vncticket={quote(d['ticket'], safe='')}")
        return {"url": url, "password": d["ticket"], "headers": dict(self.http.headers), "tls": tls_context(self.cert_pem)}

    def wait(self, task, timeout=1800):
        if not task or not str(task).startswith("UPID:"):
            return
        node, end = task.split(":")[1], time.time() + timeout
        while time.time() < end:
            s = self.call("GET", f"/nodes/{node}/tasks/{quote(task, safe='')}/status")
            if s["status"] == "stopped":
                code = s.get("exitstatus", "")
                if code != "OK" and not code.startswith("WARNINGS"):
                    raise ProviderError(f"Tâche Proxmox en échec : {code}")
                for r in self.touched:
                    if r.split("/")[-1] == task.split(":")[6]:
                        self.touched[r] = time.time()
                return
            time.sleep(1)
        raise ProviderError("La tâche Proxmox dépasse le délai prévu.")
