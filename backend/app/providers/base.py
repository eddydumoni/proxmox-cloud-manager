"""Contrat commun à tous les hyperviseurs.

Une donnée que l'hyperviseur ne communique pas vaut None : elle n'est jamais inventée.
"""
import hashlib
import socket
import ssl
from dataclasses import asdict, dataclass, field


class ProviderError(Exception):
    pass


class CertificateError(ProviderError):
    """Certificat non reconnu : l'administrateur doit approuver l'empreinte."""

    def __init__(self, pem: str):
        self.pem = pem
        self.fingerprint = fingerprint(pem)
        super().__init__("Certificat non reconnu")


@dataclass
class Guest:
    ref: str
    name: str
    type: str  # vm | ct
    status: str  # running | stopped | suspended
    node: str = ""
    cpus: int = 0
    cpu: float | None = None  # % de la capacité allouée
    mem_total: int = 0  # octets
    mem_used: int | None = None
    mem_host_view: bool = False  # mémoire vue par l'hôte : ne reflète pas l'usage interne
    disk_total: int = 0
    disk_used: int | None = None
    uptime: int = 0
    tags: list = field(default_factory=list)
    pool: str = ""
    template: bool = False
    ips: list = field(default_factory=list)
    dict = asdict


@dataclass
class Node:
    ref: str
    name: str
    status: str
    cpus: int | None = None
    cpu: float | None = None
    mem_total: int | None = None
    mem_used: int | None = None
    version: str = ""
    dict = asdict


@dataclass
class Storage:
    ref: str
    name: str
    node: str
    kind: str
    total: int = 0
    used: int = 0
    shared: bool = False
    content: str = ""
    dict = asdict


@dataclass
class Inventory:
    nodes: list
    guests: list
    storages: list

    def dict(self):
        return {k: [x.dict() for x in getattr(self, k)] for k in ("nodes", "guests", "storages")}


def fingerprint(pem: str) -> str:
    h = hashlib.sha256(ssl.PEM_cert_to_DER_cert(pem)).hexdigest().upper()
    return ":".join(h[i : i + 2] for i in range(0, 64, 2))


def tls_context(pem: str | None) -> ssl.SSLContext:
    """Sans certificat approuvé : vérification normale. Sinon : seul ce certificat exact est accepté."""
    if not pem:
        return ssl.create_default_context()
    ctx = ssl.create_default_context(cadata=pem)
    ctx.check_hostname = False
    ctx.verify_flags |= ssl.VERIFY_X509_PARTIAL_CHAIN
    ctx.verify_flags &= ~getattr(ssl, "VERIFY_X509_STRICT", 0)
    return ctx


def check_tls(host: str, port: int, pem: str | None, timeout: float = 8):
    try:
        with socket.create_connection((host, port), timeout=timeout) as raw:
            with tls_context(pem).wrap_socket(raw, server_hostname=host):
                return
    except ssl.SSLCertVerificationError:
        try:
            got = ssl.get_server_certificate((host, port), timeout=timeout)
        except OSError as e:
            raise ProviderError(f"Certificat illisible : {e}") from e
        raise CertificateError(got) from None
    except ssl.SSLError as e:
        raise ProviderError(f"Échec TLS : {e.reason or e}") from e
    except TimeoutError as e:
        raise ProviderError(f"{host}:{port} ne répond pas (pare-feu ou mauvaise adresse).") from e
    except OSError as e:
        raise ProviderError(f"{host}:{port} injoignable : {e.strerror or e}") from e


class Provider:
    """Les opérations longues renvoient un identifiant de tâche à passer à wait()."""

    kind = ""
    features: set[str] = set()

    def __init__(self, host, port, username, secret, cert_pem=None, pool=None):
        self.host, self.port, self.username, self.secret = host, port, username, secret
        self.cert_pem, self.pool = cert_pem, pool

    def close(self): ...
    def test(self) -> dict: raise NotImplementedError
    def inventory(self) -> Inventory: raise NotImplementedError
    def detail(self, ref) -> dict: return {}
    def traits(self, ref) -> dict:
        """Système et réseaux d'une machine, pour la topologie."""
        d = self.detail(ref)
        return {"os": d.get("os", ""), "networks": [n["value"].split(" · ")[0] for n in d.get("networks", [])]}

    def history(self, ref) -> list: return []  # mesures des dernières 24 h : t, cpu, mem, disk (en %)
    def options(self) -> dict: raise NotImplementedError
    def create(self, spec: dict, step) -> str: raise NotImplementedError
    def power(self, ref, action) -> str: raise NotImplementedError
    def resize(self, ref, cpus, mem_mb) -> str: raise NotImplementedError
    def delete(self, ref) -> str: raise NotImplementedError
    def clone(self, ref, name, step) -> str: raise NotImplementedError
    def migrate(self, ref, target) -> str: raise NotImplementedError
    def snapshots(self, ref) -> list: raise NotImplementedError
    def snapshot_create(self, ref, name, description) -> str: raise NotImplementedError
    def snapshot_rollback(self, ref, snap) -> str: raise NotImplementedError
    def snapshot_delete(self, ref, snap) -> str: raise NotImplementedError
    def backups(self) -> dict: return {"supported": False, "items": []}
    def backup(self, ref, storage) -> str: raise NotImplementedError
    def wait(self, task: str, timeout: int = 1800): ...
