"""Nutanix AHV par l'API v2.0 de Prism Element (aussi présente dans Community Edition)."""
import re
import time

import httpx

from .base import Guest, Inventory, Node, Provider, ProviderError, Storage, tls_context

POWER = {"start": "ON", "stop": "OFF", "shutdown": "ACPI_SHUTDOWN", "reboot": "ACPI_REBOOT"}
STATE = {"on": "running", "off": "stopped", "paused": "suspended", "suspended": "suspended"}


def ppm(stats, key):
    """Les taux Nutanix sont en parties par million ; -1 signifie « inconnu »."""
    try:
        v = float(stats[key])
    except (KeyError, TypeError, ValueError):
        return None
    return None if v < 0 else round(v / 10000, 2)


class Nutanix(Provider):
    kind = "nutanix"
    features = {"vm", "clone", "snapshots", "resize"}

    def __init__(self, *a, **kw):
        super().__init__(*a, **kw)
        self.http = httpx.Client(base_url=f"https://{self.host}:{self.port}/PrismGateway/services/rest",
                                 verify=tls_context(self.cert_pem), timeout=30, trust_env=False, auth=(self.username, self.secret))

    def close(self):
        self.http.close()

    def call(self, method, path, body=None, **params):
        try:
            r = self.http.request(method, path, json=body, params=params)
        except httpx.HTTPError as e:
            raise ProviderError(f"Prism injoignable : {e}") from e
        if r.status_code >= 400:
            try:
                msg = r.json().get("message") or r.reason_phrase
            except ValueError:
                msg = r.reason_phrase
            raise ProviderError(f"Nutanix {r.status_code} : {msg}")
        return r.json() if r.content else {}

    @staticmethod
    def uid(ref):
        if not re.fullmatch(r"[0-9a-fA-F-]{8,64}", ref):
            raise ProviderError("Référence de machine invalide.")
        return ref

    def test(self):
        c = self.call("GET", "/v2.0/cluster/")
        return {"product": "Nutanix AOS", "version": c.get("version", ""), "missing": []}

    def inventory(self):
        hosts = self.call("GET", "/v2.0/hosts/")["entities"]
        names = {h["uuid"]: h["name"] for h in hosts}
        nodes = []
        for h in hosts:
            st, mem = h.get("stats") or {}, h.get("memory_capacity_in_bytes")
            used = ppm(st, "hypervisor_memory_usage_ppm")
            nodes.append(Node(h["uuid"], h["name"], "online" if h.get("state", "NORMAL") == "NORMAL" else "offline",
                              h.get("num_cpu_threads") or h.get("num_cpu_cores"), ppm(st, "hypervisor_cpu_usage_ppm"),
                              mem, int(mem * used / 100) if mem and used is not None else None,
                              h.get("hypervisor_full_name") or ""))
        try:  # l'API v1 est la seule à donner les statistiques par VM
            stats = {v["uuid"]: v.get("stats") or {} for v in self.call("GET", "/v1/vms/")["entities"]}
        except ProviderError:
            stats = {}
        guests = []
        vms = self.call("GET", "/v2.0/vms/", include_vm_disk_config="true", include_vm_nic_config="true")["entities"]
        for v in vms:
            st, total = stats.get(v["uuid"], {}), v.get("memory_mb", 0) * 2**20
            run = STATE.get(str(v.get("power_state")).lower(), "stopped")
            mem = ppm(st, "guest.memory_usage_ppm")
            guests.append(Guest(
                ref=v["uuid"], name=v["name"], type="vm", status=run, node=names.get(v.get("host_uuid"), ""),
                cpus=v.get("num_vcpus", 0) * v.get("num_cores_per_vcpu", 1),
                cpu=ppm(st, "hypervisor_cpu_usage_ppm") if run == "running" else None, mem_total=total,
                mem_used=int(total * mem / 100) if run == "running" and mem is not None else None,
                disk_total=sum(d.get("size") or 0 for d in v.get("vm_disk_info") or [] if not d.get("is_cdrom")),
                ips=[n["ip_address"] for n in v.get("vm_nics") or [] if n.get("ip_address")]))
        stores = []
        for c in self.call("GET", "/v2.0/storage_containers/")["entities"]:
            u = c.get("usage_stats") or {}
            stores.append(Storage(c["storage_container_uuid"], c["name"], "", "container",
                                  int(u.get("storage.capacity_bytes") or c.get("max_capacity") or 0),
                                  int(u.get("storage.usage_bytes") or 0), True, "images"))
        return Inventory(nodes, guests, stores)

    def detail(self, ref):
        v = self.call("GET", f"/v2.0/vms/{self.uid(ref)}", include_vm_disk_config="true", include_vm_nic_config="true")
        return {"os": "", "description": v.get("description") or "",
                "ips": [n["ip_address"] for n in v.get("vm_nics") or [] if n.get("ip_address")],
                "networks": [{"name": f"nic{i}", "value": n.get("mac_address", "")}
                             for i, n in enumerate(v.get("vm_nics") or [])],
                "disks": [{"name": d["disk_address"].get("disk_label", "disque"),
                           "value": "CD-ROM" if d.get("is_cdrom") else f"{(d.get('size') or 0) / 2**30:.0f} Go"}
                          for d in v.get("vm_disk_info") or []]}

    def traits(self, ref):
        names = {n["uuid"]: n.get("name") or f"VLAN {n.get('vlan_id')}" for n in self.call("GET", "/v2.0/networks/")["entities"]}
        v = self.call("GET", f"/v2.0/vms/{self.uid(ref)}", include_vm_nic_config="true")
        nets = [names.get(n.get("network_uuid")) for n in v.get("vm_nics") or []]
        return {"os": "", "networks": list(dict.fromkeys(n for n in nets if n))}

    def options(self):
        images = [{"id": i["vm_disk_id"], "name": i["name"], "for": "vm",
                   "disk": i.get("image_type") == "DISK_IMAGE"}
                  for i in self.call("GET", "/v2.0/images/")["entities"] if i.get("vm_disk_id")]
        return {"pools": [], "templates": [], "nodes": [{
            "id": "", "name": "Placement automatique", "images": images,
            "storages": [{"id": s.ref, "name": s.name, "free": s.total - s.used, "for": ["vm"]}
                         for s in self.inventory().storages],
            "networks": [{"id": n["uuid"], "name": n.get("name") or f"VLAN {n.get('vlan_id')}", "external": False}
                         for n in self.call("GET", "/v2.0/networks/")["entities"]]}]}

    def create(self, spec, step):
        images = {i["id"]: i for i in self.options()["nodes"][0]["images"]}
        size, disks = spec["disk_gb"] * 2**30, []
        img = images.get(spec.get("image"))
        if img and img["disk"]:
            disks.append({"is_cdrom": False, "vm_disk_clone": {
                "disk_address": {"vmdisk_uuid": img["id"]}, "minimum_size": size,
                "storage_container_uuid": spec["storage"]}})
        else:
            disks.append({"is_cdrom": False, "vm_disk_create": {
                "size": size, "storage_container_uuid": spec["storage"]}})
            if img:
                disks.append({"is_cdrom": True, "vm_disk_clone": {"disk_address": {"vmdisk_uuid": img["id"]}}})
        step("Création de la VM")
        ref = self.wait(self.call("POST", "/v2.0/vms/", {
            "name": spec["name"], "memory_mb": spec["mem_mb"], "num_vcpus": spec["cpus"], "num_cores_per_vcpu": 1,
            "description": "Créée par Proxmox Cloud Manager", "vm_disks": disks,
            "vm_nics": [{"network_uuid": spec["network"]}]})["task_uuid"])
        if not ref:
            raise ProviderError("Nutanix n'a pas renvoyé l'identifiant de la VM créée.")
        step("VM créée", ref)
        if spec.get("start"):
            self.wait(self.power(ref, "start"))
        return ref

    def clone(self, ref, name, step, spec=None):
        step("Clonage")
        new = self.wait(self.call("POST", f"/v2.0/vms/{self.uid(ref)}/clone",
                                  {"spec_list": [{"name": name}]})["task_uuid"], other=ref)
        if not new:
            raise ProviderError("Nutanix n'a pas renvoyé l'identifiant du clone.")
        return new

    def power(self, ref, action):
        return self.call("POST", f"/v2.0/vms/{self.uid(ref)}/set_power_state/", {"transition": POWER[action]})["task_uuid"]

    def resize(self, ref, cpus, mem_mb):
        return self.call("PUT", f"/v2.0/vms/{self.uid(ref)}",
                         {"num_vcpus": cpus, "num_cores_per_vcpu": 1, "memory_mb": mem_mb})["task_uuid"]

    def delete(self, ref):
        return self.call("DELETE", f"/v2.0/vms/{self.uid(ref)}")["task_uuid"]

    def snapshots(self, ref):
        return [{"id": s["uuid"], "name": s["snapshot_name"], "description": "",
                 "created": int(s.get("created_time", 0) / 1e6) or None, "parent": None}
                for s in self.call("GET", "/v2.0/snapshots/", vm_uuid=self.uid(ref))["entities"]]

    def snapshot_create(self, ref, name, description):
        return self.call("POST", "/v2.0/snapshots/",
                         {"snapshot_specs": [{"vm_uuid": self.uid(ref), "snapshot_name": name}]})["task_uuid"]

    def snapshot_rollback(self, ref, snap):
        return self.call("POST", f"/v2.0/vms/{self.uid(ref)}/restore",
                         {"snapshot_uuid": self.uid(snap), "restore_network_configuration": True})["task_uuid"]

    def snapshot_delete(self, ref, snap):
        return self.call("DELETE", f"/v2.0/snapshots/{self.uid(snap)}")["task_uuid"]

    def wait(self, task, timeout=1800, other=None):
        """Attend la tâche et renvoie l'UUID de la VM concernée, s'il est connu."""
        end = time.time() + timeout
        while task and time.time() < end:
            t = self.call("GET", f"/v2.0/tasks/{task}")
            state = str(t.get("progress_status", "")).lower()
            if state == "succeeded":
                ids = [e["entity_id"] for e in t.get("entity_list") or []
                       if str(e.get("entity_type", "")).lower() == "vm" and e.get("entity_id") != other]
                return ids[0] if ids else None
            if state in ("failed", "aborted"):
                raise ProviderError(f"Tâche Nutanix en échec : {(t.get('meta_response') or {}).get('error_detail', state)}")
            time.sleep(1)
        if task:
            raise ProviderError("La tâche Nutanix dépasse le délai prévu.")
