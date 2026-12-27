from .base import CertificateError, Provider, ProviderError

PORTS = {"proxmox": 8006, "vmware": 443, "nutanix": 9440}


def make(kind: str, **kw) -> Provider:
    # Imports tardifs : pyVmomi pèse plusieurs dizaines de Mo en mémoire.
    if kind == "proxmox":
        from .proxmox import Proxmox as P
    elif kind == "vmware":
        from .vmware import VMware as P
    elif kind == "nutanix":
        from .nutanix import Nutanix as P
    else:
        raise ProviderError(f"Type d'hyperviseur inconnu : {kind}")
    return P(**kw)


__all__ = ["CertificateError", "PORTS", "Provider", "ProviderError", "make"]
