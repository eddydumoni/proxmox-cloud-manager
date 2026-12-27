"""API REST du portail."""
import asyncio
import json
import logging
import re
import secrets
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from typing import Literal

import websockets
from fastapi import Depends, FastAPI, HTTPException, Request, Response, WebSocket
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, field_validator, model_validator
from sqlalchemy import delete, func, select, update

from . import collector, config, core
from .db import (Alert, Audit, Base, Channel, Connection, Login, Managed, Offer, Operation, Policy, Rule, Sample,
                 Session, Setting, User, engine, now)
from .db import Request as Demand
from .providers import PORTS, CertificateError, ProviderError, make
from .providers.base import check_tls, fingerprint
from .security import COOKIE, LEVEL, audit, current, decrypt, encrypt, hash_password, login, logout, need, user_from_cookie

VERSION = "1.1.0"
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
logging.getLogger("httpx").setLevel(logging.WARNING)
DEFAULT_RULES = [("Hyperviseur injoignable", "connection", 0, 2, "critical"), ("Machine arrêtée", "stopped", 0, 2, "critical"),
                 ("Processeur saturé", "cpu", 90, 10, "warning"), ("Mémoire presque pleine", "mem", 92, 10, "warning"),
                 ("Disque presque plein", "disk", 85, 10, "warning"), ("Stockage presque plein", "storage", 85, 10, "critical")]


@asynccontextmanager
async def lifespan(_):
    Base.metadata.create_all(engine)
    with Session.begin() as s:
        s.execute(update(Operation).where(Operation.status == "running").values(
            status="error", message="Interrompue par un redémarrage du portail : vérifier l'état sur l'hyperviseur", ended=now()))
        if not s.scalar(select(func.count()).select_from(Rule)):
            s.add_all(Rule(name=n, metric=m, threshold=t, minutes=d, severity=v) for n, m, t, d, v in DEFAULT_RULES)
    stop = threading.Event()
    if config.WORKERS:
        threading.Thread(target=collector.loop, args=(stop,), daemon=True).start()
    yield
    stop.set()


app = FastAPI(title="Proxmox Cloud Manager", version=VERSION, lifespan=lifespan, docs_url="/api/docs", redoc_url=None,
              openapi_url="/api/openapi.json")
Admin, Oper, Any = Depends(need("admin")), Depends(need("operator")), Depends(current)


@app.exception_handler(ProviderError)
async def provider_error(_, e: ProviderError):
    return JSONResponse({"detail": str(e)}, 502)


@app.middleware("http")
async def headers(request: Request, call_next):
    r = await call_next(request)
    r.headers.update({"X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "same-origin"})
    if not request.url.path.startswith("/api/docs"):
        r.headers["Content-Security-Policy"] = ("default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
                                                "connect-src 'self' ws: wss:; frame-ancestors 'none'")
    if request.url.path.startswith("/api/"):
        r.headers["Cache-Control"] = "no-store"
    return r


# ---------------------------------------------------------------- comptes
Username = Field(pattern=r"^[A-Za-z0-9._-]{2,64}$")
Password = Field(min_length=12, max_length=200)


class Credentials(BaseModel):
    username: str
    password: str = Field(max_length=200)


class NewUser(BaseModel):
    username: str = Username
    password: str = Password
    role: Literal["admin", "operator", "user"] = "user"
    quota_guests: int = Field(3, ge=0, le=1000)
    quota_cpu: int = Field(8, ge=0, le=10000)
    quota_mem_gb: int = Field(16, ge=0, le=100000)
    quota_disk_gb: int = Field(100, ge=0, le=1000000)


class EditUser(BaseModel):
    password: str | None = Field(None, min_length=12, max_length=200)
    role: Literal["admin", "operator", "user"] | None = None
    active: bool | None = None
    quota_guests: int | None = Field(None, ge=0)
    quota_cpu: int | None = Field(None, ge=0)
    quota_mem_gb: int | None = Field(None, ge=0)
    quota_disk_gb: int | None = Field(None, ge=0)


def set_cookie(r: Response, raw: str):
    r.set_cookie(COOKIE, raw, max_age=config.SESSION_HOURS * 3600, httponly=True, samesite="strict", secure=config.COOKIE_SECURE)


@app.get("/api/status")
def status(request: Request):
    with Session() as s:
        ready = bool(s.scalar(select(func.count()).select_from(User)))
    u = user_from_cookie(request.cookies.get(COOKIE))
    return {"version": VERSION, "ready": ready, "user": u.dict("password") if u else None}


_setup_lock = threading.Lock()


@app.post("/api/setup")
def setup(body: NewUser, request: Request, response: Response):
    """Crée le premier administrateur. Fermé dès qu'un compte existe."""
    if request.headers.get("x-pcm") != "1":
        raise HTTPException(403, "En-tête X-PCM manquant.")
    with _setup_lock, Session.begin() as s:
        if s.scalar(select(func.count()).select_from(User)):
            raise HTTPException(409, "Le portail est déjà initialisé.")
        s.add(User(username=body.username, password=hash_password(body.password), role="admin"))
    raw, u = login(body.username, body.password, request.client.host)
    set_cookie(response, raw)
    audit(u.username, "Initialisation du portail", request=request)
    return u.dict("password")


@app.post("/api/login")
def do_login(body: Credentials, request: Request, response: Response):
    if request.headers.get("x-pcm") != "1":
        raise HTTPException(403, "En-tête X-PCM manquant.")
    try:
        raw, u = login(body.username, body.password, request.client.host)
    except HTTPException:
        audit(body.username[:64], "Échec de connexion", request=request)
        raise
    set_cookie(response, raw)
    audit(u.username, "Connexion", request=request)
    return u.dict("password")


@app.post("/api/logout")
def do_logout(request: Request, response: Response, _: User = Any):
    logout(request.cookies.get(COOKIE))
    response.delete_cookie(COOKIE)
    return {}


class NewPassword(BaseModel):
    old: str
    new: str = Password


@app.post("/api/password")
def change_password(body: NewPassword, request: Request, response: Response, u: User = Any):
    login(u.username, body.old, request.client.host)
    with Session.begin() as s:
        s.get(User, u.id).password = hash_password(body.new)
        s.execute(delete(Login).where(Login.user_id == u.id))
    raw, _ = login(u.username, body.new, request.client.host)
    set_cookie(response, raw)
    audit(u.username, "Changement de mot de passe", request=request)
    return {}


@app.get("/api/users")
def users(_: User = Admin):
    with Session() as s:
        use = {r[0]: r[1:] for r in s.execute(select(
            Managed.owner_id, func.count(), func.sum(Managed.cpu), func.sum(Managed.mem_mb), func.sum(Managed.disk_gb)
        ).group_by(Managed.owner_id))}
        return [{**u.dict("password"), "used": dict(zip(("guests", "cpu", "mem_mb", "disk_gb"), use.get(u.id, (0, 0, 0, 0))))}
                for u in s.scalars(select(User).order_by(User.username))]


@app.post("/api/users")
def add_user(body: NewUser, request: Request, me: User = Admin):
    with Session.begin() as s:
        if s.scalar(select(User).where(func.lower(User.username) == body.username.lower())):
            raise HTTPException(409, "Ce nom est déjà utilisé.")
        s.add(User(**body.model_dump(exclude={"password"}), password=hash_password(body.password)))
    audit(me.username, "Création de compte", body.username, request)
    return {}


@app.patch("/api/users/{uid}")
def edit_user(uid: int, body: EditUser, request: Request, me: User = Admin):
    data = body.model_dump(exclude_none=True)
    if uid == me.id and (data.get("active") is False or data.get("role", "admin") != "admin"):
        raise HTTPException(409, "Tu ne peux pas retirer tes propres droits d'administrateur.")
    with Session.begin() as s:
        u = s.get(User, uid) or _404()
        if pw := data.pop("password", None):
            u.password = hash_password(pw)
        for k, v in data.items():
            setattr(u, k, v)
        if pw or data.get("active") is False:
            s.execute(delete(Login).where(Login.user_id == uid))
        name = u.username
    audit(me.username, "Modification de compte", name, request)
    return {}


@app.delete("/api/users/{uid}")
def del_user(uid: int, request: Request, me: User = Admin):
    if uid == me.id:
        raise HTTPException(409, "Tu ne peux pas supprimer ton propre compte.")
    with Session.begin() as s:
        u = s.get(User, uid) or _404()
        name = u.username
        s.delete(u)
    audit(me.username, "Suppression de compte", name, request)
    return {}


def _404():
    raise HTTPException(404, "Élément introuvable.")


# ---------------------------------------------------------------- hyperviseurs
class ConnectionIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    kind: Literal["proxmox", "vmware", "nutanix"]
    host: str = Field(pattern=r"^[A-Za-z0-9.:_-]{1,255}$")
    port: int | None = Field(None, ge=1, le=65535)
    username: str = Field(min_length=1, max_length=255)
    secret: str = Field("", max_length=1000)
    pool: str | None = Field(None, max_length=80)
    protected: bool = True
    enabled: bool = True
    fingerprint: str | None = None  # empreinte approuvée par l'administrateur

    @model_validator(mode="after")
    def _check(self):
        self.port = self.port or PORTS[self.kind]
        self.pool = self.pool or None
        if self.kind == "proxmox" and not re.fullmatch(r"[^\s@!]+@[^\s@!]+![\w.-]+", self.username):
            raise ValueError("Jeton Proxmox attendu sous la forme utilisateur@domaine!nom")
        return self


def public(c: Connection) -> dict:
    st = core.state.get(c.id, {})
    inv = st.get("inventory")
    return {**c.dict("secret", "cert_pem"), "fingerprint": fingerprint(c.cert_pem) if c.cert_pem else None,
            "ok": st.get("ok"), "error": st.get("error", ""), "ts": st.get("ts"), "info": st.get("info"),
            "features": st.get("features", []), "guests": len(inv.guests) if inv else 0}


def verify(body: ConnectionIn, secret: str, known: str | None) -> tuple[str | None, dict]:
    """Teste réellement la connexion ; renvoie le certificat à épingler et les informations du serveur."""
    pem = known
    try:
        check_tls(body.host, body.port, pem)
    except CertificateError as e:
        if body.fingerprint != e.fingerprint:
            raise HTTPException(428, {"message": "Certificat à approuver", "fingerprint": e.fingerprint,
                                      "changed": bool(known)}) from None
        pem = e.pem
    p = make(body.kind, host=body.host, port=body.port, username=body.username, secret=secret, cert_pem=pem, pool=body.pool)
    try:
        return pem, p.test()
    finally:
        p.close()


@app.get("/api/connections")
def connections(_: User = Oper):
    with Session() as s:
        return [public(c) for c in s.scalars(select(Connection).order_by(Connection.id))]


@app.post("/api/connections")
def add_connection(body: ConnectionIn, request: Request, me: User = Admin):
    if not body.secret:
        raise HTTPException(422, "Le secret est obligatoire.")
    pem, info = verify(body, body.secret, None)
    with Session.begin() as s:
        if s.scalar(select(Connection).where(Connection.name == body.name)):
            raise HTTPException(409, "Ce nom est déjà utilisé.")
        c = Connection(**body.model_dump(exclude={"secret", "fingerprint"}), secret=encrypt(body.secret), cert_pem=pem)
        s.add(c)
    audit(me.username, "Ajout d'hyperviseur", body.name, request)
    collector.collect(c)
    return {**public(c), "info": info}


@app.put("/api/connections/{cid}")
def edit_connection(cid: int, body: ConnectionIn, request: Request, me: User = Admin):
    old = core.connection(cid)
    if not body.secret and (body.host, body.port) != (old.host, old.port):
        raise HTTPException(422, "Nouvelle adresse : ressaisis le secret.")  # évite d'envoyer le secret ailleurs
    secret = body.secret or decrypt(old.secret)
    pem = old.cert_pem
    if body.enabled:
        pem, _ = verify(body, secret, old.cert_pem if body.host == old.host else None)
    with Session.begin() as s:
        c = s.get(Connection, cid)
        for k, v in body.model_dump(exclude={"secret", "fingerprint", "kind"}).items():
            setattr(c, k, v)
        c.secret, c.cert_pem = encrypt(secret), pem
    core.drop(cid)
    core.state.pop(cid, None)
    audit(me.username, "Modification d'hyperviseur" + ("" if body.protected == old.protected else
          " (protection activée)" if body.protected else " (protection levée)"), body.name, request)
    if c.enabled:
        core.refresh(c)
    return public(c)


@app.delete("/api/connections/{cid}")
def del_connection(cid: int, request: Request, me: User = Admin):
    with Session.begin() as s:
        c = s.get(Connection, cid) or _404()
        name = c.name
        s.delete(c)
        s.execute(delete(Alert).where(Alert.connection_id == cid))
    core.drop(cid)
    core.state.pop(cid, None)
    audit(me.username, "Retrait d'hyperviseur", name, request)
    return {}


@app.get("/api/connections/{cid}/options")
def options(cid: int, _: User = Oper):
    return core.provider(core.connection(cid)).options()


# ---------------------------------------------------------------- inventaire
@app.get("/api/inventory")
def inventory(u: User = Any):
    with Session() as s:
        conns = s.scalars(select(Connection).where(Connection.enabled).order_by(Connection.id)).all()
        man = core.managed_map(s)
    out = {"connections": [], "nodes": [], "guests": [], "storages": []}
    staff = LEVEL[u.role] > 0
    for c in conns:
        st = core.state.get(c.id, {})
        p = public(c)
        out["connections"].append(p if staff else {k: p[k] for k in ("id", "name", "kind", "ok", "features", "ts", "protected", "error")})
        inv = st.get("inventory")
        if not inv:
            continue
        for g in inv.guests:
            m = man.get((c.id, g.ref))
            m = m if m and m["name"] == g.name else None
            if staff or (m and m["owner_id"] == u.id):
                out["guests"].append({**g.dict(), "connection_id": c.id, "managed": m,
                                      "locked": c.protected and not m})
        if staff:
            out["nodes"] += [{**n.dict(), "connection_id": c.id} for n in inv.nodes]
            out["storages"] += [{**d.dict(), "connection_id": c.id} for d in inv.storages]
    return out


@app.post("/api/refresh")
def refresh(_: User = Oper):
    with Session() as s:
        conns = s.scalars(select(Connection).where(Connection.enabled)).all()
    for c in conns:
        core.refresh(c)
    return {}


@app.get("/api/history")
def history(connection_id: int, ref: str, hours: int = 24, u: User = Any):
    if ref.startswith(("node:", "storage:")):
        if LEVEL[u.role] == 0:
            raise HTTPException(403, "Droits insuffisants.")
    else:
        core.authorize(u, core.connection(connection_id), ref, "view")
    hours = min(max(hours, 1), 24 * config.RETENTION_DAYS)
    size = max(60, hours * 3600 // 180)
    bucket = (Sample.ts - Sample.ts % size).label("t")
    with Session() as s:
        rows = s.execute(select(bucket, func.avg(Sample.cpu), func.avg(Sample.mem), func.avg(Sample.disk)).where(
            Sample.connection_id == connection_id, Sample.ref == ref, Sample.ts > now() - hours * 3600
        ).group_by(bucket).order_by(bucket)).all()
    return [{"t": r[0], "cpu": r[1], "mem": r[2], "disk": r[3]} for r in rows]


@app.get("/api/trends")
def trends(u: User = Any):
    """Processeur et mémoire de chaque machine sur 24 h, par demi-heure. Un trou vaut None."""
    size, n = 1800, 48
    first = now() // size - n + 1
    slot = (Sample.ts - Sample.ts % size).label("t")
    with Session() as s:
        conns = s.scalars(select(Connection).where(Connection.enabled)).all()
        man = core.managed_map(s)
        rows = s.execute(select(Sample.connection_id, Sample.ref, slot, func.avg(Sample.cpu), func.avg(Sample.mem)).where(
            Sample.ts >= first * size).group_by(Sample.connection_id, Sample.ref, slot)).all()
    allowed = set()
    for c in conns:
        inv = core.state.get(c.id, {}).get("inventory")
        for g in inv.guests if inv else []:
            m = man.get((c.id, g.ref))
            if LEVEL[u.role] or (m and m["name"] == g.name and m["owner_id"] == u.id):
                allowed.add((c.id, g.ref))
    out = {}
    for cid, ref, t, cpu, mem in rows:
        i = t // size - first
        if (cid, ref) in allowed and 0 <= i < n:
            row = out.setdefault(f"{cid}|{ref}", {"cpu": [None] * n, "mem": [None] * n})
            row["cpu"][i] = None if cpu is None else round(cpu, 1)
            row["mem"][i] = None if mem is None else round(mem, 1)
    return {"start": first * size, "step": size, "guests": out}


_traits: dict[tuple, tuple] = {}  # (connexion, ref, nom) -> (date de lecture, système et réseaux)


@app.get("/api/traits")
def traits(_: User = Oper):
    """Système et réseaux de chaque machine. Relu au plus toutes les 10 minutes ; une machine illisible est omise."""
    with Session() as s:
        conns = s.scalars(select(Connection).where(Connection.enabled)).all()

    def read(c):
        st, got = core.state.get(c.id, {}), {}
        inv = st.get("inventory")
        for g in inv.guests if inv else []:
            key = (c.id, g.ref, g.name)
            old = _traits.get(key)
            if st.get("ok") and (not old or old[0] < now() - 600):
                try:
                    old = _traits[key] = (now(), core.provider(c).traits(g.ref))
                except ProviderError:
                    pass
            if old:
                got[f"{c.id}|{g.ref}"] = old[1]
        return got

    out = {}
    if conns:
        with ThreadPoolExecutor(min(8, len(conns))) as ex:
            for got in ex.map(read, conns):
                out |= got
    alive = {(int(k.split("|", 1)[0]), k.split("|", 1)[1]) for k in out}
    for key in [k for k in list(_traits) if k[:2] not in alive]:
        _traits.pop(key, None)
    return out


# ---------------------------------------------------------------- machines
class Target(BaseModel):
    connection_id: int
    ref: str = Field(max_length=200)


class PowerIn(Target):
    action: Literal["start", "stop", "shutdown", "reboot"]


class ResizeIn(Target):
    cpus: int = Field(ge=1, le=128)
    mem_mb: int = Field(ge=64, le=4194304)


class DeleteIn(Target):
    confirm: str


SNAP = r"^[A-Za-z][A-Za-z0-9_-]{1,39}$"


class SnapIn(Target):
    name: str = Field(pattern=SNAP)
    description: str = Field("", max_length=300)


class SnapRef(Target):
    snapshot: str = Field(max_length=100)


HOST = r"^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$"


class CloneIn(Target):
    name: str = Field(pattern=HOST)


class MigrateIn(Target):
    node: str = Field(max_length=100)


class BackupIn(Target):
    storage: str = Field(pattern=r"^[\w.-]+$")


SAFE_ID = r"^[\w.\-]*$"  # ni virgule ni « = » : ces valeurs entrent dans des options composées


class Spec(BaseModel):
    type: Literal["vm", "ct", "clone"]
    node: str = Field("", pattern=r"^[\w.-]*$")
    name: str = Field("", pattern=r"^$|" + HOST)
    image: str = Field("", max_length=300, pattern=r"^[^,=\n]*$")
    storage: str = Field("", pattern=r"^[\w.\- ]*$")
    network: str = Field("", pattern=SAFE_ID)
    cpus: int = Field(ge=1, le=128)
    mem_mb: int = Field(ge=64, le=4194304)
    disk_gb: int = Field(ge=1, le=65536)
    os: str = Field("", pattern=r"^\w*$")
    ip: str = Field("dhcp", pattern=r"^(dhcp|manual|\d{1,3}(\.\d{1,3}){3}/\d{1,2})$")
    gateway: str = Field("", pattern=r"^$|^\d{1,3}(\.\d{1,3}){3}$")
    start: bool = False


SSH = re.compile(r"^(ssh-(ed25519|rsa)|ecdsa-sha2-nistp\d+) [A-Za-z0-9+/=]+( [^\n]{0,200})?$")


class Access(BaseModel):
    password: str = Field("", max_length=64)
    ssh_key: str = Field("", max_length=2000)

    @field_validator("password")
    @classmethod
    def _pw(cls, v):
        if v and len(v) < 8:
            raise ValueError("8 caractères au minimum")
        return v

    @field_validator("ssh_key")
    @classmethod
    def _key(cls, v):
        v = v.strip()
        if v and not SSH.match(v):
            raise ValueError("clé publique SSH invalide")
        return v


class CreateIn(Spec, Access):
    connection_id: int
    owner_id: int | None = None
    days: int | None = Field(None, ge=1, le=3650)

    @model_validator(mode="after")
    def _check(self):
        if not self.name:
            raise ValueError("le nom est obligatoire")
        need_access(self.type, self.password, self.ssh_key)
        return self


def need_access(kind, password, key):
    if kind == "ct" and not (password or key):
        raise ValueError("un conteneur demande un mot de passe root ou une clé SSH")


@app.post("/api/guests")
def create(body: CreateIn, request: Request, me: User = Oper):
    c = core.connection(body.connection_id)
    owner = me
    if body.owner_id and body.owner_id != me.id:
        with Session() as s:
            owner = s.get(User, body.owner_id) or _404()
    core.check_quota(owner, body.cpus, body.mem_mb, body.disk_gb)
    spec = body.model_dump(exclude={"connection_id", "owner_id", "days"})
    audit(me.username, "Création de machine", body.name, request)
    return {"operation": core.provision(me.username, owner, c, spec, now() + body.days * 86400 if body.days else None)}


@app.get("/api/guests/detail")
def detail(connection_id: int, ref: str, u: User = Any):
    c = core.connection(connection_id)
    core.authorize(u, c, ref, "view")
    p = core.provider(c)
    d = p.detail(ref)
    try:
        d["snapshots"] = p.snapshots(ref) if "snapshots" in p.features else []
    except ProviderError as e:
        d["snapshots"], d["snapshots_error"] = [], str(e)
    return d


def act(u, body: Target, action: str, label: str, fn, request, done=None):
    c = core.connection(body.connection_id)
    g = core.authorize(u, c, body.ref, action)
    oid = core.submit(u.username, c, body.ref, g.name, action, fn, done)
    audit(u.username, label, g.name, request)
    return {"operation": oid}


@app.post("/api/guests/power")
def power(b: PowerIn, request: Request, u: User = Any):
    label = {"start": "Démarrage", "stop": "Arrêt forcé", "shutdown": "Arrêt", "reboot": "Redémarrage"}[b.action]
    if b.action == "start":
        with Session() as s:
            m = s.scalar(select(Managed).where(Managed.connection_id == b.connection_id, Managed.ref == b.ref))
        if m and m.expires and m.expires < now():
            raise HTTPException(409, "Le bail est terminé. Un opérateur doit le prolonger avant le démarrage.")
    return act(u, b, b.action, label, lambda p, _: p.wait(p.power(b.ref, b.action)), request)


@app.post("/api/guests/resize")
def resize(b: ResizeIn, request: Request, u: User = Any):
    with Session() as s:
        m = s.scalar(select(Managed).where(Managed.connection_id == b.connection_id, Managed.ref == b.ref))
        owner = s.get(User, m.owner_id) if m and m.owner_id else None
    if owner:
        core.check_quota(owner, b.cpus - m.cpu, b.mem_mb - m.mem_mb, 0, new=0)

    def done(ok, _):
        if ok and m:
            with Session.begin() as s:
                s.execute(update(Managed).where(Managed.id == m.id).values(cpu=b.cpus, mem_mb=b.mem_mb))

    return act(u, b, "resize", f"Ressources : {b.cpus} vCPU, {b.mem_mb} Mo",
               lambda p, _: p.wait(p.resize(b.ref, b.cpus, b.mem_mb)), request, done)


@app.post("/api/guests/delete")
def remove(b: DeleteIn, request: Request, u: User = Any):
    c = core.connection(b.connection_id)
    core.refresh(c)
    g = core.authorize(u, c, b.ref, "delete")
    if b.confirm != g.name:
        raise HTTPException(409, "Le nom saisi ne correspond pas.")
    if g.status == "running":
        raise HTTPException(409, "Arrête la machine avant de la supprimer.")

    def done(ok, _):
        if ok:
            with Session.begin() as s:
                s.execute(delete(Managed).where(Managed.connection_id == b.connection_id, Managed.ref == b.ref))

    return act(u, b, "delete", "Suppression de machine", lambda p, _: p.wait(p.delete(b.ref)), request, done)


@app.post("/api/guests/clone")
def clone(b: CloneIn, request: Request, u: User = Oper):
    c = core.connection(b.connection_id)
    g = core.authorize(u, c, b.ref, "view")
    spec = dict(name=b.name, cpus=g.cpus or 1, mem_mb=g.mem_total // 2**20, disk_gb=round(g.disk_total / 2**30))
    core.check_quota(u, spec["cpus"], spec["mem_mb"], spec["disk_gb"])

    def fn(p, step):
        return p.clone(b.ref, b.name, step)

    def done(ok, ref):
        if ok:
            with Session.begin() as s:
                s.execute(delete(Managed).where(Managed.connection_id == c.id, Managed.ref == ref))
                s.add(Managed(connection_id=c.id, ref=ref, name=b.name, owner_id=u.id, cpu=spec["cpus"],
                              mem_mb=spec["mem_mb"], disk_gb=spec["disk_gb"]))

    oid = core.submit(u.username, c, "", b.name, "clone", fn, done)
    audit(u.username, f"Clonage de {g.name}", b.name, request)
    return {"operation": oid}


@app.post("/api/guests/migrate")
def migrate(b: MigrateIn, request: Request, u: User = Oper):
    c = core.connection(b.connection_id)
    inv = core.state[c.id]["inventory"]
    if b.node not in {n.ref for n in inv.nodes}:
        raise HTTPException(404, "Nœud de destination introuvable.")

    def done(ok, _):
        if ok and c.kind == "proxmox":  # la référence Proxmox contient le nom du nœud
            with Session.begin() as s:
                s.execute(update(Managed).where(Managed.connection_id == c.id, Managed.ref == b.ref).values(
                    ref=f"{b.node}/{b.ref.split('/', 1)[1]}"))

    return act(u, b, "migrate", f"Migration vers {b.node}", lambda p, _: p.wait(p.migrate(b.ref, b.node)), request, done)


@app.post("/api/guests/snapshot")
def snap_create(b: SnapIn, request: Request, u: User = Any):
    return act(u, b, "snapshot_create", f"Snapshot {b.name}",
               lambda p, _: p.wait(p.snapshot_create(b.ref, b.name, b.description)), request)


@app.post("/api/guests/snapshot/rollback")
def snap_rollback(b: SnapRef, request: Request, u: User = Any):
    return act(u, b, "snapshot_rollback", f"Retour au snapshot {b.snapshot}",
               lambda p, _: p.wait(p.snapshot_rollback(b.ref, b.snapshot)), request)


@app.post("/api/guests/snapshot/delete")
def snap_delete(b: SnapRef, request: Request, u: User = Any):
    return act(u, b, "snapshot_delete", f"Suppression du snapshot {b.snapshot}",
               lambda p, _: p.wait(p.snapshot_delete(b.ref, b.snapshot)), request)


@app.post("/api/guests/backup")
def backup(b: BackupIn, request: Request, u: User = Oper):
    return act(u, b, "backup", f"Sauvegarde vers {b.storage}", lambda p, _: p.wait(p.backup(b.ref, b.storage)), request)


class LeaseIn(Target):
    days: int | None = Field(None, ge=1, le=3650)
    owner_id: int | None = None


@app.post("/api/guests/lease")
def lease(b: LeaseIn, request: Request, u: User = Oper):
    g = core.guest(b.connection_id, b.ref)
    with Session.begin() as s:
        m = s.scalar(select(Managed).where(Managed.connection_id == b.connection_id, Managed.ref == b.ref)) or _404()
        m.expires = now() + b.days * 86400 if b.days else None
        if b.owner_id:
            m.owner_id = (s.get(User, b.owner_id) or _404()).id
    audit(u.username, f"Bail : {b.days} jours" if b.days else "Bail sans fin", g.name, request)
    return {}


# ---------------------------------------------------------------- console
_tickets: dict[str, dict] = {}


@app.post("/api/guests/console")
def console(b: Target, request: Request, u: User = Any):
    c = core.connection(b.connection_id)
    g = core.authorize(u, c, b.ref, "console")
    p = core.provider(c)
    if "console" not in p.features:
        raise HTTPException(501, "Console non disponible pour cet hyperviseur.")
    if g.status != "running":
        raise HTTPException(409, "La machine est arrêtée.")
    t = p.console(b.ref)
    for k in [k for k, v in _tickets.items() if v["until"] < time.time()]:
        _tickets.pop(k, None)
    key = secrets.token_urlsafe(24)
    _tickets[key] = {**t, "until": time.time() + 10, "user": u.id}
    audit(u.username, "Ouverture de console", g.name, request)
    return {"id": key, "password": t["password"]}


@app.websocket("/api/console/{key}")
async def console_ws(ws: WebSocket, key: str):
    t = _tickets.pop(key, None)
    u = user_from_cookie(ws.cookies.get(COOKIE))
    origin = (ws.headers.get("origin") or "").split("://")[-1]
    if not (t and u and t["user"] == u.id and t["until"] > time.time() and origin == ws.headers.get("host")):
        await ws.close(4403)
        return
    auth = {k: v for k, v in t["headers"].items() if k.lower() == "authorization"}
    try:
        async with websockets.connect(t["url"], additional_headers=auth, ssl=t["tls"], subprotocols=["binary"],
                                      max_size=None, proxy=None) as up:
            await ws.accept(subprotocol="binary" if "binary" in ws.scope.get("subprotocols", []) else None)

            async def down():
                async for m in up:
                    await (ws.send_bytes(m) if isinstance(m, bytes) else ws.send_text(m))

            async def upward():
                while True:
                    m = await ws.receive()
                    if m["type"] == "websocket.disconnect":
                        return
                    await up.send(m.get("bytes") if m.get("bytes") is not None else m.get("text", ""))

            tasks = [asyncio.create_task(down()), asyncio.create_task(upward())]
            _, rest = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for x in rest:
                x.cancel()
    except (OSError, websockets.WebSocketException) as e:
        logging.getLogger("pcm").warning("console : %s", type(e).__name__)
    try:
        await ws.close()
    except RuntimeError:
        pass


# ---------------------------------------------------------------- suivi
@app.get("/api/operations")
def operations(limit: int = 100, u: User = Any):
    q = select(Operation).order_by(Operation.id.desc()).limit(min(limit, 500))
    if LEVEL[u.role] == 0:
        q = q.where(Operation.username == u.username)
    with Session() as s:
        return [o.dict() for o in s.scalars(q)]


@app.get("/api/audit")
def get_audit(limit: int = 300, _: User = Admin):
    with Session() as s:
        return [a.dict() for a in s.scalars(select(Audit).order_by(Audit.id.desc()).limit(min(limit, 1000)))]


@app.get("/api/backups")
def backups(_: User = Oper):
    with Session() as s:
        conns = s.scalars(select(Connection).where(Connection.enabled)).all()
    out = []
    for c in conns:
        st = core.state.get(c.id, {})
        row = {"connection_id": c.id, "name": c.name, "kind": c.kind, "supported": False, "storages": [], "items": [], "error": ""}
        try:
            row.update(core.provider(c).backups())
        except ProviderError as e:
            row["error"] = str(e)
        last = {}
        for b in row["items"]:
            last.setdefault(str(b["vmid"]), b["created"])
        row["guests"] = [{"ref": g.ref, "name": g.name, "last": last.get(g.ref.split("/")[-1])}
                         for g in st["inventory"].guests if not g.template] if st.get("inventory") else []
        out.append(row)
    return out


@app.get("/api/insights")
def insights(_: User = Oper):
    """Pistes d'optimisation fondées uniquement sur les mesures enregistrées."""
    since = now() - 7 * 86400
    with Session() as s:
        conns = {c.id: c for c in s.scalars(select(Connection).where(Connection.enabled))}
        rows = s.execute(select(Sample.connection_id, Sample.ref, func.count(), func.min(Sample.ts), func.max(Sample.ts),
                                func.avg(Sample.cpu), func.max(Sample.cpu), func.max(Sample.mem), func.max(Sample.disk))
                         .where(Sample.ts > since).group_by(Sample.connection_id, Sample.ref)).all()
        price = getattr(s.get(Setting, "price"), "value", None)
    stats = {(r[0], r[1]): r[2:] for r in rows}
    tips, first = [], min((r[3] for r in rows), default=None)
    for cid in conns:
        inv = core.state.get(cid, {}).get("inventory")
        for g in inv.guests if inv else []:
            st = stats.get((cid, g.ref))
            base = {"connection_id": cid, "ref": g.ref, "name": g.name}
            if g.template:
                continue
            if g.status == "stopped":
                tips.append({**base, "kind": "stopped", "gain_mem": 0, "gain_disk": g.disk_total,
                             "text": f"Arrêtée, mais occupe {g.disk_total / 2**30:.0f} Go de disque."})
            if not st or st[2] - st[1] < 3600:
                continue  # moins d'une heure de mesures : trop peu pour conclure
            _, _, _, avg, peak, mem, disk = st
            if g.status == "running" and avg is not None and avg < 2 and peak < 5:
                tips.append({**base, "kind": "idle", "gain_mem": g.mem_total, "gain_disk": 0,
                             "text": f"Presque inactive : {f'{avg:.1f}'.replace('.', ',')} % de processeur en moyenne, {peak:.0f} % au maximum. Vérifie son rôle avant de l'arrêter."})
            if mem is not None and mem < 50 and g.mem_total > 512 * 2**20:
                want = max(256, -(-int(g.mem_total * mem / 100 * 1.4 / 2**20) // 128) * 128)
                gain = g.mem_total - want * 2**20
                if gain > 128 * 2**20:
                    tips.append({**base, "kind": "oversized", "gain_mem": gain, "gain_disk": 0, "mem_mb": want,
                                 "text": f"Mémoire surdimensionnée : {mem:.0f} % utilisés au maximum. {want} Mo suffiraient, avec 40 % de marge."})
            if mem is not None and mem > 90:
                tips.append({**base, "kind": "undersized", "gain_mem": 0, "gain_disk": 0,
                             "text": f"Mémoire trop juste : pic à {mem:.0f} %."})
            if disk is not None and disk > 80:
                tips.append({**base, "kind": "disk", "gain_mem": 0, "gain_disk": 0, "text": f"Disque rempli à {disk:.0f} %."})
    return {"since": first, "tips": tips, "price": price}


# ---------------------------------------------------------------- self-service
class OfferIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    description: str = Field("", max_length=500)
    connection_id: int
    spec: Spec
    approval: bool = True
    max_days: int = Field(30, ge=1, le=3650)
    enabled: bool = True


def monthly(spec: dict, price: dict | None) -> float | None:
    """Coût mensuel d'une offre, ou None tant que l'administrateur n'a saisi aucun tarif."""
    if not price or not any(price.values()):
        return None
    return round(spec["cpus"] * price["cpu"] + spec["mem_mb"] / 1024 * price["ram"] + spec["disk_gb"] * price["disk"], 2)


@app.get("/api/offers")
def offers(u: User = Any):
    with Session() as s:
        q = select(Offer).order_by(Offer.id)
        price = getattr(s.get(Setting, "price"), "value", None)
        return [{**o.dict(), "cost": monthly(o.spec, price)} for o in s.scalars(q if LEVEL[u.role] else q.where(Offer.enabled))]


@app.post("/api/offers")
def add_offer(b: OfferIn, request: Request, me: User = Admin):
    core.connection(b.connection_id)
    with Session.begin() as s:
        s.add(Offer(**b.model_dump()))
    audit(me.username, "Création d'offre", b.name, request)
    return {}


@app.put("/api/offers/{oid}")
def edit_offer(oid: int, b: OfferIn, request: Request, me: User = Admin):
    with Session.begin() as s:
        o = s.get(Offer, oid) or _404()
        for k, v in b.model_dump().items():
            setattr(o, k, v)
    audit(me.username, "Modification d'offre", b.name, request)
    return {}


@app.delete("/api/offers/{oid}")
def del_offer(oid: int, request: Request, me: User = Admin):
    with Session.begin() as s:
        o = s.get(Offer, oid) or _404()
        name = o.name
        s.delete(o)
    audit(me.username, "Suppression d'offre", name, request)
    return {}


class DemandIn(Access):
    offer_id: int
    name: str = Field(pattern=HOST)
    reason: str = Field("", max_length=500)
    days: int = Field(ge=1, le=3650)


@app.get("/api/requests")
def requests(u: User = Any):
    with Session() as s:
        q = select(Demand, User.username, Offer.name).join(User, User.id == Demand.user_id).join(
            Offer, Offer.id == Demand.offer_id).order_by(Demand.id.desc()).limit(200)
        if LEVEL[u.role] == 0:
            q = q.where(Demand.user_id == u.id)
        return [{**r.dict("secret"), "username": n, "offer": o} for r, n, o in s.execute(q)]


@app.post("/api/requests")
def add_request(b: DemandIn, request: Request, u: User = Any):
    with Session.begin() as s:
        o = s.get(Offer, b.offer_id)
        if not o or not o.enabled:
            _404()
        if b.days > o.max_days:
            raise HTTPException(422, f"Durée maximale : {o.max_days} jours.")
        try:
            need_access(o.spec["type"], b.password, b.ssh_key)
        except ValueError as e:
            raise HTTPException(422, str(e).capitalize() + ".") from None
        core.check_quota(u, o.spec["cpus"], o.spec["mem_mb"], o.spec["disk_gb"])
        d = Demand(user_id=u.id, offer_id=o.id, name=b.name, reason=b.reason, days=b.days,
                   secret=encrypt(json.dumps({"password": b.password, "ssh_key": b.ssh_key})))
        s.add(d)
        s.flush()
        rid, auto = d.id, not o.approval
    audit(u.username, "Demande de machine", b.name, request)
    if auto:
        fulfil(rid, "automatique")
    else:
        core.pool.submit(collector.notify, "🖥️ Nouvelle demande", f"{u.username} demande « {b.name} » ({o.name}).")
    return {"id": rid}


def fulfil(rid: int, by: str):
    with Session.begin() as s:
        # Passage atomique à « provisioning » : deux validations simultanées ne créent qu'une machine.
        if not s.execute(update(Demand).where(Demand.id == rid, Demand.status == "pending").values(
                status="provisioning", decided_by=by)).rowcount:
            raise HTTPException(409, "Cette demande a déjà été traitée.")
        d = s.get(Demand, rid)
        o, owner = s.get(Offer, d.offer_id), s.get(User, d.user_id)
    c = core.connection(o.connection_id)

    def done(ok, _):
        with Session.begin() as s:
            s.execute(update(Demand).where(Demand.id == rid).values(status="ready" if ok else "failed", secret=""))

    try:
        core.check_quota(owner, o.spec["cpus"], o.spec["mem_mb"], o.spec["disk_gb"])
        op = core.provision(by, owner, c, {**o.spec, **json.loads(decrypt(d.secret)), "name": d.name},
                            now() + d.days * 86400, done)
    except HTTPException:
        with Session.begin() as s:
            s.execute(update(Demand).where(Demand.id == rid).values(status="pending", decided_by=""))
        raise
    with Session.begin() as s:
        s.execute(update(Demand).where(Demand.id == rid).values(operation_id=op))


class Decision(BaseModel):
    approve: bool
    comment: str = Field("", max_length=500)


@app.post("/api/requests/{rid}/decision")
def decide(rid: int, b: Decision, request: Request, me: User = Oper):
    if b.approve:
        fulfil(rid, me.username)
    else:
        with Session.begin() as s:
            if not s.execute(update(Demand).where(Demand.id == rid, Demand.status == "pending").values(
                    status="rejected", decided_by=me.username, comment=b.comment, secret="")).rowcount:
                raise HTTPException(409, "Cette demande a déjà été traitée.")
    audit(me.username, "Demande acceptée" if b.approve else "Demande refusée", str(rid), request)
    return {}


# ---------------------------------------------------------------- automatisation et alertes
class PolicyIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    connection_id: int
    refs: list[str] = Field(min_length=1, max_length=500)
    every_hours: int = Field(24, ge=1, le=720)
    keep: int = Field(3, ge=1, le=30)
    enabled: bool = True


class RuleIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    metric: Literal["cpu", "mem", "disk", "storage", "stopped", "connection"]
    threshold: float = Field(90, ge=0, le=100)
    minutes: int = Field(5, ge=0, le=1440)
    severity: Literal["warning", "critical"] = "warning"
    enabled: bool = True


class ChannelIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    kind: Literal["telegram", "ntfy", "webhook"]
    token: str = Field("", max_length=300)
    chat_id: str = Field("", max_length=100)
    url: str = Field("", max_length=500)

    @model_validator(mode="after")
    def _check(self):
        if self.kind == "telegram" and not (re.fullmatch(r"\d+:[\w-]+", self.token) and self.chat_id):
            raise ValueError("jeton du bot et identifiant de discussion obligatoires")
        if self.kind != "telegram" and not re.match(r"^https?://", self.url):
            raise ValueError("adresse http(s) obligatoire")
        return self


def crud(path, model, schema, label, write):
    @app.get(f"/api/{path}", name=f"list_{path}")
    def lst(_: User = Oper):
        with Session() as s:
            return [x.dict() for x in s.scalars(select(model).order_by(model.id))]

    @app.post(f"/api/{path}", name=f"add_{path}")
    def add(b: schema, request: Request, me: User = Depends(need(write))):
        with Session.begin() as s:
            s.add(model(**b.model_dump()))
        audit(me.username, f"Création : {label}", b.name, request)
        return {}

    @app.put(f"/api/{path}/{{i}}", name=f"edit_{path}")
    def edit(i: int, b: schema, request: Request, me: User = Depends(need(write))):
        with Session.begin() as s:
            x = s.get(model, i) or _404()
            for k, v in b.model_dump().items():
                setattr(x, k, v)
        audit(me.username, f"Modification : {label}", b.name, request)
        return {}

    @app.delete(f"/api/{path}/{{i}}", name=f"del_{path}")
    def rm(i: int, request: Request, me: User = Depends(need(write))):
        with Session.begin() as s:
            x = s.get(model, i) or _404()
            name = x.name
            s.delete(x)
        audit(me.username, f"Suppression : {label}", name, request)
        return {}


crud("policies", Policy, PolicyIn, "snapshots planifiés", "operator")
crud("rules", Rule, RuleIn, "règle d'alerte", "admin")


@app.post("/api/policies/{i}/run")
def run_now(i: int, request: Request, me: User = Oper):
    with Session.begin() as s:
        p = s.get(Policy, i) or _404()
        p.last_run = now()
    audit(me.username, "Lancement : snapshots planifiés", p.name, request)
    return {"operations": collector.run_policy(p)}


@app.get("/api/alerts")
def alerts(_: User = Oper):
    with Session() as s:
        q = select(Alert, Rule.name).join(Rule, Rule.id == Alert.rule_id).where(Alert.fired.is_not(None))
        return [{**a.dict(), "rule": n} for a, n in s.execute(q.order_by(Alert.resolved.is_not(None), Alert.id.desc()).limit(200))]


@app.get("/api/channels")
def channels(_: User = Admin):
    with Session() as s:
        return [c.dict("config") for c in s.scalars(select(Channel))]


@app.post("/api/channels")
def add_channel(b: ChannelIn, request: Request, me: User = Admin):
    cfg = {"token": b.token, "chat_id": b.chat_id} if b.kind == "telegram" else {"url": b.url}
    try:
        collector.send(b.kind, cfg, "✅ Proxmox Cloud Manager", "Ce canal recevra les alertes du portail.")
    except Exception as e:  # noqa: BLE001 - message neutre : l'erreur brute peut contenir le jeton
        raise HTTPException(502, f"Le message de test n'est pas parti ({type(e).__name__}).") from None
    with Session.begin() as s:
        s.add(Channel(name=b.name, kind=b.kind, config=encrypt(json.dumps(cfg))))
    audit(me.username, "Ajout de canal d'alerte", b.name, request)
    return {}


@app.delete("/api/channels/{i}")
def del_channel(i: int, request: Request, me: User = Admin):
    with Session.begin() as s:
        c = s.get(Channel, i) or _404()
        s.delete(c)
    audit(me.username, "Retrait de canal d'alerte", c.name, request)
    return {}


class Price(BaseModel):
    cpu: float = Field(0, ge=0, le=10000)
    ram: float = Field(0, ge=0, le=10000)
    disk: float = Field(0, ge=0, le=1000)


@app.put("/api/price")
def set_price(b: Price, request: Request, me: User = Admin):
    with Session.begin() as s:
        s.merge(Setting(key="price", value=b.model_dump()))
    audit(me.username, "Modification des tarifs", request=request)
    return {}


@app.get("/metrics", response_class=PlainTextResponse)
def metrics(request: Request):
    """Export Prometheus, ouvert seulement si PCM_METRICS_TOKEN est défini."""
    if not config.METRICS_TOKEN or not secrets.compare_digest(
            request.headers.get("authorization", "").encode(), f"Bearer {config.METRICS_TOKEN}".encode()):
        raise HTTPException(404)
    esc = lambda v: str(v).replace("\\", "\\\\").replace('"', '\\"').replace("\n", " ")  # noqa: E731
    rows: dict[str, list] = {k: [] for k in ("up", "guest_running", "guest_cpu_percent", "guest_memory_percent",
                                             "guest_disk_percent", "storage_used_percent")}
    with Session() as s:
        conns = s.scalars(select(Connection).where(Connection.enabled)).all()
    for c in conns:
        st = core.state.get(c.id, {})
        lab = f'connection="{esc(c.name)}",kind="{c.kind}"'
        rows["up"].append((lab, int(bool(st.get("ok")))))
        inv = st.get("inventory")
        if not (st.get("ok") and inv):
            continue
        for g in inv.guests:
            gl = f'{lab},name="{esc(g.name)}",ref="{esc(g.ref)}",type="{g.type}"'
            rows["guest_running"].append((gl, int(g.status == "running")))
            if g.status == "running":
                for k, v in zip(("cpu", "memory", "disk"), collector.guest_values(g)):
                    if v is not None:
                        rows[f"guest_{k}_percent"].append((gl, v))
        for d in inv.storages:
            if d.total:
                rows["storage_used_percent"].append((f'{lab},storage="{esc(d.name)}",node="{esc(d.node)}"',
                                                     collector.pct(d.used, d.total)))
    return "".join(f"# TYPE pcm_{k} gauge\n" + "".join(f"pcm_{k}{{{a}}} {v}\n" for a, v in r) for k, r in rows.items() if r)


# ---------------------------------------------------------------- interface
if config.STATIC.is_dir():
    app.mount("/assets", StaticFiles(directory=config.STATIC / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str):
        if path.startswith("api/"):
            raise HTTPException(404)
        f = (config.STATIC / path).resolve()
        return FileResponse(f if path and f.is_file() and f.is_relative_to(config.STATIC.resolve()) else config.STATIC / "index.html")
