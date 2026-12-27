"""Connexions actives, inventaire en mémoire et exécution des opérations."""
import logging
import threading
from concurrent.futures import ThreadPoolExecutor

from fastapi import HTTPException
from sqlalchemy import func, select

from .db import Connection, Managed, Operation, Session, User, now
from .providers import Provider, ProviderError, make
from .security import LEVEL, decrypt

log = logging.getLogger("pcm")
pool = ThreadPoolExecutor(8, thread_name_prefix="op")
_providers: dict[int, Provider] = {}
_lock = threading.Lock()
state: dict[int, dict] = {}  # connexion -> {ts, ok, error, info, inventory}


def provider(c: Connection) -> Provider:
    with _lock:
        if c.id not in _providers:
            _providers[c.id] = make(c.kind, host=c.host, port=c.port, username=c.username, secret=decrypt(c.secret),
                                    cert_pem=c.cert_pem, pool=c.pool)
        return _providers[c.id]


def drop(cid: int):
    with _lock:
        p = _providers.pop(cid, None)
    if p:
        p.close()


def connection(cid: int) -> Connection:
    with Session() as s:
        c = s.get(Connection, cid)
    if not c:
        raise HTTPException(404, "Connexion introuvable.")
    return c


def refresh(c: Connection) -> dict:
    """Relit l'inventaire. En cas de panne, le dernier état connu est gardé et daté."""
    old = state.get(c.id, {})
    try:
        p = provider(c)
        try:
            inv = p.inventory()
        except ProviderError:  # session expirée : une seule nouvelle tentative avec une session neuve
            drop(c.id)
            p = provider(c)
            inv = p.inventory()
        info = old.get("info") or p.test()
        state[c.id] = {"ts": now(), "ok": True, "error": "", "info": info, "inventory": inv,
                       "features": sorted(p.features)}
    except Exception as e:  # noqa: BLE001 - une connexion en panne ne doit pas arrêter les autres
        drop(c.id)
        if not isinstance(e, ProviderError):
            log.exception("inventaire %s", c.name)
        state[c.id] = {**old, "ok": False, "error": str(e)}
    return state[c.id]


def guest(cid: int, ref: str):
    inv = state.get(cid, {}).get("inventory")
    g = next((g for g in inv.guests if g.ref == ref), None) if inv else None
    if not g:
        raise HTTPException(404, "Machine introuvable dans l'inventaire.")
    return g


def managed_map(s) -> dict:
    names = dict(s.execute(select(User.id, User.username)).all())
    return {(m.connection_id, m.ref): {**m.dict("id"), "owner": names.get(m.owner_id)} for m in s.scalars(select(Managed))}


SAFE = {"view", "snapshot_create", "backup", "console"}  # n'altèrent pas une machine protégée


def authorize(u: User, c: Connection, ref: str, action: str):
    """Un utilisateur n'agit que sur ses machines ; une connexion protégée n'autorise que celles du portail."""
    g = guest(c.id, ref)
    with Session() as s:
        m = s.scalar(select(Managed).where(Managed.connection_id == c.id, Managed.ref == ref))
    # Un identifiant Proxmox libéré peut être réattribué : le nom doit aussi correspondre.
    if m and m.name != g.name:
        m = None
    if LEVEL[u.role] == 0 and not (m and m.owner_id == u.id):
        raise HTTPException(404, "Machine introuvable.")
    if c.protected and not m and action not in SAFE:
        raise HTTPException(423, "Machine protégée : elle n'a pas été créée par le portail. "
                                 "Un administrateur peut lever la protection de la connexion.")
    return g


def check_quota(u: User, cpus: int, mem_mb: int, disk_gb: int, new: int = 1):
    if u.role == "admin":
        return
    with Session() as s:
        n, cpu, mem, disk = s.execute(select(
            func.count(), func.coalesce(func.sum(Managed.cpu), 0), func.coalesce(func.sum(Managed.mem_mb), 0),
            func.coalesce(func.sum(Managed.disk_gb), 0)).where(Managed.owner_id == u.id)).one()
    for label, used, limit in (("machines", n + new, u.quota_guests), ("vCPU", cpu + cpus, u.quota_cpu),
                               ("Go de mémoire", (mem + mem_mb) / 1024, u.quota_mem_gb),
                               ("Go de disque", disk + disk_gb, u.quota_disk_gb)):
        if used > limit:
            raise HTTPException(409, f"Quota dépassé pour {u.username} : {used:g} {label} demandés, {limit} autorisés.")


def submit(username: str, c: Connection, ref: str, target: str, action: str, fn, done=None) -> int:
    """Lance fn(provider, step) en arrière-plan et suit son résultat."""
    with Session.begin() as s:
        if ref and s.scalar(select(Operation.id).where(Operation.connection_id == c.id, Operation.ref == ref,
                                                       Operation.status == "running")):
            raise HTTPException(409, "Une opération est déjà en cours sur cette machine.")
        op = Operation(connection_id=c.id, ref=ref, target=target, action=action, username=username, message="En attente")
        s.add(op)
        s.flush()
        oid = op.id

    def update(**kw):
        with Session.begin() as s:
            o = s.get(Operation, oid)
            for k, v in kw.items():
                setattr(o, k, v)

    def step(message, new_ref=None):
        update(message=message, **({"ref": new_ref} if new_ref else {}))

    def run():
        ok, result = False, None
        try:
            step("En cours")
            p = provider(c)
            result = fn(p, step)
            ok = True
            update(status="ok", message="Terminé", ended=now())
        except Exception as e:  # noqa: BLE001 - toute erreur doit apparaître dans l'opération
            if not isinstance(e, (ProviderError, HTTPException)):
                log.exception("opération %s", oid)
            update(status="error", message=str(getattr(e, "detail", e)) or type(e).__name__, ended=now())
        try:
            if done:
                done(ok, result)
        finally:
            refresh(c)

    pool.submit(run)
    return oid


def provision(username: str, owner: User, c: Connection, spec: dict, expires: int | None, done=None) -> int:
    """Crée une machine et l'enregistre dès que son identifiant est connu."""
    seen = {}

    def register(ref):
        if not ref or ref in seen:
            return
        seen[ref] = True
        with Session.begin() as s:
            old = s.scalar(select(Managed).where(Managed.connection_id == c.id, Managed.ref == ref))
            if old:
                s.delete(old)
                s.flush()
            s.add(Managed(connection_id=c.id, ref=ref, name=spec["name"], owner_id=owner.id, expires=expires,
                          cpu=spec["cpus"], mem_mb=spec["mem_mb"], disk_gb=spec["disk_gb"]))

    def fn(p, step):
        def s2(message, ref=None):
            step(message, ref)
            register(ref)
        ref = p.create(spec, s2)
        register(ref)
        step("Vérification", ref)
        return ref

    def after(ok, ref):
        if not ok and seen:
            refresh(c)
            inv = state.get(c.id, {}).get("inventory")
            alive = {(g.ref, g.name) for g in inv.guests} if inv else set()
            with Session.begin() as s:
                for r in seen:
                    if (r, spec["name"]) not in alive:
                        for m in s.scalars(select(Managed).where(Managed.connection_id == c.id, Managed.ref == r)):
                            s.delete(m)
        if done:
            done(ok, ref)

    return submit(username, c, "", spec["name"], "create", fn, after)
