"""VMware vSphere : ESXi autonome ou vCenter, par l'API SOAP officielle (pyVmomi)."""
import re
import time

from pyVim.connect import Disconnect, SmartConnect
from pyVmomi import vim, vmodl

from .base import Guest, Inventory, Node, Provider, ProviderError, Storage, tls_context

POWER = {"poweredOn": "running", "poweredOff": "stopped", "suspended": "suspended"}


def guarded(fn):
    """Traduit les erreurs vSphere en messages lisibles."""

    def run(*a, **kw):
        try:
            return fn(*a, **kw)
        except vim.fault.InvalidLogin as e:
            raise ProviderError("vSphere : identifiant ou mot de passe refusé.") from e
        except vim.fault.RestrictedVersion as e:
            raise ProviderError("Licence ESXi gratuite : l'API est en lecture seule sur cet hôte.") from e
        except vim.fault.NoPermission as e:
            raise ProviderError(f"vSphere : privilège manquant ({e.privilegeId}).") from e
        except vmodl.MethodFault as e:
            raise ProviderError(f"vSphere : {e.msg or type(e).__name__}") from e
        except OSError as e:
            raise ProviderError(f"vSphere injoignable : {e}") from e

    return run


class VMware(Provider):
    kind = "vmware"
    features = {"vm", "clone", "snapshots", "migrate", "resize"}

    @guarded
    def __init__(self, *a, **kw):
        super().__init__(*a, **kw)
        self.si = SmartConnect(host=self.host, port=self.port, user=self.username, pwd=self.secret,
                               sslContext=tls_context(self.cert_pem), httpConnectionTimeout=30)
        self.content = self.si.RetrieveContent()
        self.vcenter = self.content.about.apiType == "VirtualCenter"
        if not self.vcenter:
            self.features = self.features - {"clone", "migrate"}  # réservés à vCenter

    def close(self):
        try:
            Disconnect(self.si)
        except Exception:  # noqa: BLE001 - la session expire seule
            pass

    def props(self, kind, paths):
        """Lit plusieurs propriétés de tous les objets d'un type en une seule requête."""
        view = self.content.viewManager.CreateContainerView(self.content.rootFolder, [kind], True)
        pc = vmodl.query.PropertyCollector
        try:
            spec = pc.FilterSpec(
                objectSet=[pc.ObjectSpec(obj=view, skip=True, selectSet=[
                    pc.TraversalSpec(name="v", path="view", skip=False, type=vim.view.ContainerView)])],
                propSet=[pc.PropertySpec(type=kind, pathSet=paths)])
            res = self.content.propertyCollector.RetrievePropertiesEx([spec], pc.RetrieveOptions())
            while res:
                for o in res.objects:
                    yield o.obj, {p.name: p.val for p in o.propSet}
                res = self.content.propertyCollector.ContinueRetrievePropertiesEx(res.token) if res.token else None
        finally:
            view.Destroy()

    def vm(self, ref):
        if not re.fullmatch(r"[\w-]+", ref):
            raise ProviderError("Référence de machine invalide.")
        return vim.VirtualMachine(ref, self.si._stub)

    @guarded
    def test(self):
        a = self.content.about
        return {"product": a.name, "version": a.version, "missing": []}

    @guarded
    def inventory(self):
        nodes, mhz = [], {}
        for h, p in self.props(vim.HostSystem, ["name", "summary", "runtime.connectionState"]):
            hw, q = p["summary"].hardware, p["summary"].quickStats
            cap = hw.cpuMhz * hw.numCpuCores
            mhz[h._moId] = (p["name"], hw.cpuMhz)
            nodes.append(Node(h._moId, p["name"], "online" if p["runtime.connectionState"] == "connected" else "offline",
                              hw.numCpuThreads, round(q.overallCpuUsage / cap * 100, 2) if q.overallCpuUsage and cap else None,
                              hw.memorySize, q.overallMemoryUsage * 2**20 if q.overallMemoryUsage else None,
                              p["summary"].config.product.version if p["summary"].config.product else ""))
        guests = []
        for v, p in self.props(vim.VirtualMachine, ["name", "summary.config", "summary.quickStats", "summary.storage",
                                                    "runtime.powerState", "guest.ipAddress", "runtime.host"]):
            c, q = p["summary.config"], p["summary.quickStats"]
            node, clock = mhz.get(p["runtime.host"]._moId if p.get("runtime.host") else "", ("", 0))
            run = POWER.get(p["runtime.powerState"], "stopped")
            cap = clock * (c.numCpu or 0)
            total = (c.memorySizeMB or 0) * 2**20
            st = p.get("summary.storage")
            guests.append(Guest(
                ref=v._moId, name=p["name"], type="vm", status=run, node=node, cpus=c.numCpu or 0,
                cpu=round(q.overallCpuUsage / cap * 100, 2) if run == "running" and cap and q.overallCpuUsage is not None else None,
                mem_total=total, mem_used=q.guestMemoryUsage * 2**20 if run == "running" and q.guestMemoryUsage else None,
                disk_total=(st.committed + st.uncommitted) if st else 0,
                uptime=q.uptimeSeconds or 0, template=bool(c.template),
                ips=[p["guest.ipAddress"]] if p.get("guest.ipAddress") else []))
        stores = [Storage(d._moId, p["summary"].name, "", p["summary"].type, p["summary"].capacity,
                          p["summary"].capacity - p["summary"].freeSpace, bool(p["summary"].multipleHostAccess), "images")
                  for d, p in self.props(vim.Datastore, ["summary"]) if p["summary"].accessible]
        return Inventory(nodes, guests, stores)

    @guarded
    def detail(self, ref):
        v = self.vm(ref)
        dev = v.config.hardware.device if v.config else []
        return {"os": v.config.guestFullName if v.config else "", "description": v.config.annotation if v.config else "",
                "ips": [i for n in (v.guest.net or []) for i in (n.ipAddress or []) if ":" not in i],
                "disks": [{"name": d.deviceInfo.label, "value": f"{d.capacityInKB / 2**20:.0f} Go"}
                          for d in dev if isinstance(d, vim.vm.device.VirtualDisk)],
                "networks": [{"name": d.deviceInfo.label, "value": f"{d.deviceInfo.summary} · {d.macAddress}"}
                             for d in dev if isinstance(d, vim.vm.device.VirtualEthernetCard)]}

    @guarded
    def traits(self, ref):
        v = self.vm(ref)
        return {"os": v.config.guestFullName if v.config else "", "networks": [n.name for n in v.network]}

    @guarded
    def options(self):
        out = {"pools": [], "nodes": [], "templates": [
            {"id": g.ref, "name": g.name, "node": g.node} for g in self.inventory().guests if g.template]}
        for h, p in self.props(vim.HostSystem, ["name", "datastore", "network", "runtime.connectionState"]):
            if p["runtime.connectionState"] != "connected":
                continue
            stores = [d for d in p["datastore"] if d.summary.accessible]
            out["nodes"].append({
                "id": h._moId, "name": p["name"], "images": [i for d in stores for i in self.isos(d)],
                "storages": [{"id": d.name, "free": d.summary.freeSpace, "for": ["vm"]} for d in stores],
                "networks": [{"id": n._moId, "name": n.name, "external": False} for n in p["network"]]})
        return out

    def isos(self, ds):
        spec = vim.host.DatastoreBrowser.SearchSpec(matchPattern=["*.iso"])
        try:
            task = ds.browser.SearchDatastoreSubFolders_Task(f"[{ds.name}]", spec)
            self.wait(task._moId, 20)
            return [{"id": r.folderPath + (" " if r.folderPath.endswith("]") else "/" if not r.folderPath.endswith("/") else "")
                     + f.path, "name": f.path, "for": "vm"} for r in task.info.result or [] for f in r.file or []]
        except (ProviderError, vmodl.MethodFault):
            return []

    @guarded
    def create(self, spec, step):
        host = vim.HostSystem(spec["node"], self.si._stub)
        if spec["type"] == "clone":
            return self.clone(spec["image"], spec["name"], step, spec)
        dc = host.parent
        while not isinstance(dc, vim.Datacenter):
            dc = dc.parent
        D, change = vim.vm.device, []

        def add(device, file_op=None):
            change.append(D.VirtualDeviceSpec(operation="add", device=device, fileOperation=file_op))

        add(D.ParaVirtualSCSIController(key=1000, busNumber=0, sharedBus="noSharing"))
        add(D.VirtualDisk(key=2000, controllerKey=1000, unitNumber=0, capacityInKB=spec["disk_gb"] * 2**20,
                          backing=D.VirtualDisk.FlatVer2BackingInfo(diskMode="persistent", thinProvisioned=True,
                                                                    fileName=f"[{spec['storage']}]")), "create")
        net = next((n for n in host.network if n._moId == spec["network"]), None)
        if not net:
            raise ProviderError("Réseau introuvable sur cet hôte.")
        if isinstance(net, vim.dvs.DistributedVirtualPortgroup):
            back = D.VirtualEthernetCard.DistributedVirtualPortBackingInfo(port=vim.dvs.PortConnection(
                portgroupKey=net.key, switchUuid=net.config.distributedVirtualSwitch.uuid))
        else:
            back = D.VirtualEthernetCard.NetworkBackingInfo(deviceName=net.name)
        add(D.VirtualVmxnet3(key=4000, backing=back, connectable=D.VirtualDevice.ConnectInfo(
            startConnected=True, allowGuestControl=True)))
        if spec.get("image"):
            add(D.VirtualIDEController(key=200, busNumber=0))
            add(D.VirtualCdrom(key=3000, controllerKey=200, unitNumber=0,
                               backing=D.VirtualCdrom.IsoBackingInfo(fileName=spec["image"]),
                               connectable=D.VirtualDevice.ConnectInfo(startConnected=True, allowGuestControl=True)))
        step("Création de la VM")
        conf = vim.vm.ConfigSpec(name=spec["name"], memoryMB=spec["mem_mb"], numCPUs=spec["cpus"],
                                 guestId=spec.get("os") or "otherLinux64Guest", deviceChange=change,
                                 annotation="Créée par Proxmox Cloud Manager",
                                 files=vim.vm.FileInfo(vmPathName=f"[{spec['storage']}]"))
        task = dc.vmFolder.CreateVM_Task(config=conf, pool=host.parent.resourcePool, host=host)
        self.wait(task._moId)
        ref = task.info.result._moId
        step("VM créée", ref)
        if spec.get("start"):
            self.wait(self.power(ref, "start"))
        return ref

    @guarded
    def clone(self, ref, name, step, spec=None):
        src = self.vm(ref)
        step("Clonage")
        rel = vim.vm.RelocateSpec()
        if src.config.template:
            host = vim.HostSystem(spec["node"], self.si._stub) if spec and spec.get("node") else src.runtime.host
            rel = vim.vm.RelocateSpec(pool=host.parent.resourcePool, host=host)
        conf = vim.vm.ConfigSpec(numCPUs=spec["cpus"], memoryMB=spec["mem_mb"]) if spec else None
        task = src.CloneVM_Task(folder=src.parent, name=name, spec=vim.vm.CloneSpec(
            location=rel, powerOn=bool(spec and spec.get("start")), template=False, config=conf))
        self.wait(task._moId)
        return task.info.result._moId

    @guarded
    def power(self, ref, action):
        v = self.vm(ref)
        if action == "start":
            return v.PowerOnVM_Task()._moId
        if action == "stop":
            return v.PowerOffVM_Task()._moId
        if v.guest.toolsRunningStatus != "guestToolsRunning":
            raise ProviderError("VMware Tools absent : arrêt propre impossible. Utilise l'arrêt forcé.")
        v.ShutdownGuest() if action == "shutdown" else v.RebootGuest()
        return ""

    @guarded
    def resize(self, ref, cpus, mem_mb):
        return self.vm(ref).ReconfigVM_Task(vim.vm.ConfigSpec(numCPUs=cpus, memoryMB=mem_mb))._moId

    @guarded
    def delete(self, ref):
        return self.vm(ref).Destroy_Task()._moId

    @guarded
    def migrate(self, ref, target):
        return self.vm(ref).MigrateVM_Task(host=vim.HostSystem(target, self.si._stub), priority="defaultPriority")._moId

    @guarded
    def snapshots(self, ref):
        out, info = [], getattr(self.vm(ref), "snapshot", None)

        def walk(items, parent):
            for s in items:
                out.append({"id": s.snapshot._moId, "name": s.name, "description": s.description,
                            "created": int(s.createTime.timestamp()), "parent": parent})
                walk(s.childSnapshotList or [], s.name)

        walk(info.rootSnapshotList if info else [], None)
        return out

    @guarded
    def snapshot_create(self, ref, name, description):
        return self.vm(ref).CreateSnapshot_Task(name=name, description=description, memory=False, quiesce=False)._moId

    def _snap(self, ref, snap):
        if snap not in {s["id"] for s in self.snapshots(ref)}:
            raise ProviderError("Snapshot introuvable sur cette machine.")
        return vim.vm.Snapshot(snap, self.si._stub)

    @guarded
    def snapshot_rollback(self, ref, snap):
        return self._snap(ref, snap).RevertToSnapshot_Task()._moId

    @guarded
    def snapshot_delete(self, ref, snap):
        return self._snap(ref, snap).RemoveSnapshot_Task(removeChildren=False)._moId

    @guarded
    def wait(self, task, timeout=1800):
        if not task:
            return
        t, end = vim.Task(task, self.si._stub), time.time() + timeout
        while time.time() < end:
            info = t.info
            if info.state == "success":
                return
            if info.state == "error":
                raise ProviderError(f"Tâche vSphere en échec : {info.error.msg or type(info.error).__name__}")
            time.sleep(0.5)
        raise ProviderError("La tâche vSphere dépasse le délai prévu.")


