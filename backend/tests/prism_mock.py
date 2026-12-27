"""Imitation minimale de Prism Element v2.0, écrite d'après la documentation. Elle ne remplace pas un essai sur un vrai cluster."""
import uuid

from fastapi import Depends, FastAPI, HTTPException
from fastapi.security import HTTPBasic, HTTPBasicCredentials

basic = HTTPBasic()


def check(c: HTTPBasicCredentials = Depends(basic)):
    if (c.username, c.password) != ("admin", "secret"):
        raise HTTPException(401)


app = FastAPI(dependencies=[Depends(check)])
P = "/PrismGateway/services/rest"
HOST, BOX, NET, IMG = (str(uuid.uuid4()) for _ in range(4))
vms, snaps, tasks = {}, {}, {}


def add(name, state="on"):
    u = str(uuid.uuid4())
    vms[u] = {"uuid": u, "name": name, "power_state": state, "num_vcpus": 2, "num_cores_per_vcpu": 1, "memory_mb": 4096,
              "host_uuid": HOST if state == "on" else None, "vm_nics": [{"ip_address": "192.0.2.60", "mac_address": "50:6b:8d:00:00:01", "network_uuid": NET}],
              "vm_disk_info": [{"is_cdrom": False, "size": 40 * 2**30, "disk_address": {"disk_label": "scsi.0"}}]}
    return u


add("AHV-WEB01")


def task(vm=None):
    t = str(uuid.uuid4())
    tasks[t] = {"progress_status": "Succeeded", "entity_list": [{"entity_id": vm, "entity_type": "VM"}] if vm else []}
    return {"task_uuid": t}


@app.get(P + "/v2.0/cluster/")
def cluster(): return {"name": "test", "version": "6.10"}
@app.get(P + "/v2.0/hosts/")
def hosts():
    return {"entities": [{"uuid": HOST, "name": "AHV-1", "state": "NORMAL", "num_cpu_threads": 16, "memory_capacity_in_bytes": 64 * 2**30,
                          "stats": {"hypervisor_cpu_usage_ppm": "120000", "hypervisor_memory_usage_ppm": "500000"}}]}
@app.get(P + "/v1/vms/")
def v1(): return {"entities": [{"uuid": u, "stats": {"hypervisor_cpu_usage_ppm": "53000", "guest.memory_usage_ppm": "-1"}} for u in vms]}
@app.get(P + "/v2.0/vms/")
def lst(): return {"entities": list(vms.values())}
@app.get(P + "/v2.0/vms/{u}")
def one(u: str): return vms[u]
@app.post(P + "/v2.0/vms/", status_code=201)
def new(b: dict):
    assert b["vm_disks"][0]["vm_disk_create"]["storage_container_uuid"] == BOX and b["vm_nics"][0]["network_uuid"] == NET
    u = add(b["name"], "off")
    vms[u].update(num_vcpus=b["num_vcpus"], memory_mb=b["memory_mb"])
    return task(u)
@app.put(P + "/v2.0/vms/{u}")
def put(u: str, b: dict):
    vms[u].update(b)
    return task(u)
@app.delete(P + "/v2.0/vms/{u}")
def rm(u: str):
    vms.pop(u)
    return task(u)
@app.post(P + "/v2.0/vms/{u}/set_power_state/", status_code=201)
def power(u: str, b: dict):
    vms[u]["power_state"] = "on" if b["transition"] in ("ON", "ACPI_REBOOT") else "off"
    return task(u)
@app.get(P + "/v2.0/storage_containers/")
def boxes(): return {"entities": [{"storage_container_uuid": BOX, "name": "default", "usage_stats": {"storage.capacity_bytes": "1000", "storage.usage_bytes": "250"}}]}
@app.get(P + "/v2.0/networks/")
def nets(): return {"entities": [{"uuid": NET, "name": "VLAN10", "vlan_id": 10}]}
@app.get(P + "/v2.0/images/")
def images(): return {"entities": [{"uuid": "x", "name": "debian.iso", "vm_disk_id": IMG, "image_type": "ISO_IMAGE"}]}
@app.get(P + "/v2.0/snapshots/")
def sl(vm_uuid: str): return {"entities": [s for s in snaps.values() if s["vm_uuid"] == vm_uuid]}
@app.post(P + "/v2.0/snapshots/", status_code=201)
def sc(b: dict):
    s, u = b["snapshot_specs"][0], str(uuid.uuid4())
    snaps[u] = {"uuid": u, "vm_uuid": s["vm_uuid"], "snapshot_name": s["snapshot_name"], "created_time": 1790000000000000}
    return task()
@app.post(P + "/v2.0/vms/{u}/restore", status_code=201)
def restore(u: str, b: dict):
    assert b["snapshot_uuid"] in snaps
    return task(u)
@app.delete(P + "/v2.0/snapshots/{s}")
def sd(s: str):
    snaps.pop(s)
    return task()
@app.get(P + "/v2.0/tasks/{t}")
def tk(t: str): return tasks[t]
