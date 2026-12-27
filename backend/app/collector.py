"""Boucle de fond : métriques, alertes, baux, snapshots planifiés, purge."""
import json
import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import httpx
from sqlalchemy import delete, insert, select

from . import config, core
from .db import (Alert, Audit, Channel, Connection, Login, Managed, Operation, Policy, Rule, Sample, Session, now)
from .security import decrypt

log = logging.getLogger("pcm.collector")
UNITS = {"cpu": "du processeur", "mem": "de la mémoire", "disk": "du disque", "storage": "du stockage"}


def pct(used, total):
    return round(used / total * 100, 2) if used is not None and total else None


def guest_values(g):
    return g.cpu, None if g.mem_host_view else pct(g.mem_used, g.mem_total), pct(g.disk_used, g.disk_total)


def backfill(c: Connection, inv, ts: int):
    p, rows = core.provider(c), []
    for g in inv.guests:
        if g.status == "running" and not g.template:
            try:
                rows += [{"connection_id": c.id, "ref": g.ref, "ts": h["t"], "cpu": h["cpu"], "mem": h["mem"], "disk": h["disk"]}
                         for h in p.history(g.ref) if h["t"] < ts]
            except Exception as e:  # noqa: BLE001 - facultatif : la collecte continue sans historique
                log.warning("historique de %s : %s", g.name, type(e).__name__)
    if rows:
        with Session.begin() as s:
            s.execute(insert(Sample), rows)


def collect(c: Connection):
    st = core.refresh(c)
    if not st["ok"]:
        return
    ts, inv = now(), st["inventory"]
    with Session() as s:
        first = not s.scalar(select(Sample.id).where(Sample.connection_id == c.id).limit(1))
    if first:
        backfill(c, inv, ts)
    with Session.begin() as s:
        for g in inv.guests:
            if g.status == "running":
                cpu, mem, disk = guest_values(g)
                s.add(Sample(connection_id=c.id, ref=g.ref, ts=ts, cpu=cpu, mem=mem, disk=disk))
        for n in inv.nodes:
            if n.cpu is not None:
                s.add(Sample(connection_id=c.id, ref=f"node:{n.ref}", ts=ts, cpu=n.cpu, mem=pct(n.mem_used, n.mem_total)))
        for d in inv.storages:
            s.add(Sample(connection_id=c.id, ref=f"storage:{d.ref}", ts=ts, disk=pct(d.used, d.total)))
        # Une machine supprimée hors du portail ne doit plus compter dans les quotas.
        alive = {(g.ref, g.name) for g in inv.guests}
        busy = set(s.scalars(select(Operation.ref).where(Operation.connection_id == c.id, Operation.status == "running")))
        for m in s.scalars(select(Managed).where(Managed.connection_id == c.id, Managed.created < ts - 600)):
            if (m.ref, m.name) not in alive and m.ref not in busy:
                s.delete(m)


def problems(rule: Rule, conns, s):
    """Donne (connexion, ref, cible, message) pour chaque dépassement en cours."""
    for c in conns:
        st = core.state.get(c.id)
        if not st:
            continue
        if rule.metric == "connection":
            if not st["ok"]:
                yield c.id, "", c.name, f"{c.name} ne répond plus : {st['error']}"
            continue
        if not st["ok"] or not st.get("inventory"):
            continue
        inv = st["inventory"]
        if rule.metric == "storage":
            for d in inv.storages:
                v = pct(d.used, d.total)
                if v is not None and v >= rule.threshold:
                    yield c.id, f"storage:{d.ref}", d.name, f"{d.name} : {v:.0f} % {UNITS['storage']} (seuil {rule.threshold:g} %)"
            continue
        for g in inv.guests:
            if g.template:
                continue
            if rule.metric == "stopped":
                if g.status == "stopped" and s.scalar(select(Sample.id).where(
                        Sample.connection_id == c.id, Sample.ref == g.ref, Sample.ts > now() - 86400).limit(1)):
                    last = s.scalar(select(Operation.action).where(
                        Operation.connection_id == c.id, Operation.ref == g.ref, Operation.status == "ok",
                        Operation.action.in_(("start", "stop", "shutdown", "expire", "reboot"))).order_by(Operation.id.desc()).limit(1))
                    if last not in ("stop", "shutdown", "expire"):
                        yield c.id, g.ref, g.name, f"{g.name} s'est arrêtée sans demande du portail"
            elif g.status == "running":
                v = dict(zip(("cpu", "mem", "disk"), guest_values(g))).get(rule.metric)
                if v is not None and v >= rule.threshold:
                    yield c.id, g.ref, g.name, f"{g.name} : {v:.0f} % {UNITS[rule.metric]} (seuil {rule.threshold:g} %)"


def evaluate():
    messages = []
    with Session.begin() as s:
        conns = s.scalars(select(Connection).where(Connection.enabled)).all()
        for rule in s.scalars(select(Rule)):
            opened = {(a.connection_id, a.ref): a for a in
                      s.scalars(select(Alert).where(Alert.rule_id == rule.id, Alert.resolved.is_(None)))}
            current = {(p[0], p[1]): p for p in problems(rule, conns, s)} if rule.enabled else {}
            for key, (cid, ref, target, msg) in current.items():
                a = opened.pop(key, None)
                if not a:
                    a = Alert(rule_id=rule.id, connection_id=cid, ref=ref, target=target, severity=rule.severity,
                              message=msg, since=now())
                    s.add(a)
                a.message = msg
                if a.fired is None and now() - a.since >= rule.minutes * 60:
                    a.fired = now()
                    messages.append(("alerte", rule, msg))
            for a in opened.values():
                if a.fired is None:
                    s.delete(a)
                else:
                    a.resolved = now()
                    messages.append(("résolue", rule, a.message))
    for kind, rule, msg in messages:
        notify(f"{'🔴' if kind == 'alerte' else '🟢'} {rule.name} — {kind}", msg)


def send(kind: str, cfg: dict, title: str, text: str):
    with httpx.Client(timeout=10) as h:
        if kind == "telegram":
            r = h.post(f"https://api.telegram.org/bot{cfg['token']}/sendMessage",
                       json={"chat_id": cfg["chat_id"], "text": f"{title}\n{text}"})
        elif kind == "ntfy":
            r = h.post(cfg["url"], content=f"{title}\n{text}".encode())
        else:
            r = h.post(cfg["url"], json={"title": title, "text": text, "content": f"{title}\n{text}"})
    if r.status_code >= 400:
        raise RuntimeError(f"Le service a répondu {r.status_code}")


def notify(title, text):
    with Session() as s:
        channels = s.scalars(select(Channel).where(Channel.enabled)).all()
    for ch in channels:
        try:
            send(ch.kind, json.loads(decrypt(ch.config)), title, text)
        except Exception as e:  # noqa: BLE001 - le jeton Telegram figure dans l'URL : ne pas journaliser l'erreur brute
            log.warning("notification %s impossible : %s", ch.name, type(e).__name__)


def expire_leases():
    """À la fin du bail, la machine est arrêtée. Elle n'est jamais supprimée automatiquement."""
    with Session() as s:
        due = s.scalars(select(Managed).where(Managed.expires.is_not(None), Managed.expires < now())).all()
        conns = {c.id: c for c in s.scalars(select(Connection).where(Connection.enabled))}
    for m in due:
        c, inv = conns.get(m.connection_id), core.state.get(m.connection_id, {}).get("inventory")
        g = next((g for g in inv.guests if (g.ref, g.name) == (m.ref, m.name)), None) if inv else None
        if c and g and g.status == "running":
            try:
                core.submit("système", c, m.ref, m.name, "expire", lambda p, step, r=m.ref: p.wait(p.power(r, "stop")))
            except Exception:  # noqa: BLE001 - opération déjà en cours : on réessaie au prochain passage
                continue
            notify("⏱️ Bail terminé", f"{m.name} a été arrêtée. Ses données sont conservées.")


def run_policy(pol: Policy):
    c = core.connection(pol.connection_id)
    inv = core.state.get(c.id, {}).get("inventory")
    if not inv:
        return []
    names, ids, prefix = {g.ref: g.name for g in inv.guests}, [], f"auto{pol.id}-"

    def job(ref):
        def fn(p, step):
            step("Création du snapshot")
            p.wait(p.snapshot_create(ref, prefix + time.strftime("%Y%m%d-%H%M%S"), f"Planifié : {pol.name}"))
            # Seuls les snapshots de cette politique sont concernés par la rétention.
            mine = sorted((x for x in p.snapshots(ref) if x["name"].startswith(prefix)), key=lambda x: x["name"])
            for old in mine[: -pol.keep]:
                step(f"Suppression de {old['name']}")
                p.wait(p.snapshot_delete(ref, old["id"]))
        return fn

    for ref in pol.refs:
        if ref in names:
            try:
                ids.append(core.submit("système", c, ref, names[ref], "snapshot_auto", job(ref)))
            except Exception as e:  # noqa: BLE001
                log.warning("politique %s, %s : %s", pol.name, names[ref], getattr(e, "detail", e))
    return ids


def run_policies():
    with Session.begin() as s:
        due = [p for p in s.scalars(select(Policy).where(Policy.enabled)) if now() - p.last_run >= p.every_hours * 3600]
        for p in due:
            p.last_run = now()
    for p in due:
        run_policy(p)


def purge():
    with Session.begin() as s:
        s.execute(delete(Sample).where(Sample.ts < now() - config.RETENTION_DAYS * 86400))
        s.execute(delete(Login).where(Login.expires < now()))
        s.execute(delete(Audit).where(Audit.ts < now() - 365 * 86400))


def tick():
    with Session() as s:
        conns = s.scalars(select(Connection).where(Connection.enabled)).all()
    if conns:
        with ThreadPoolExecutor(min(8, len(conns))) as ex:
            list(ex.map(collect, conns))
    evaluate()
    expire_leases()
    run_policies()


def loop(stop: threading.Event):
    n = 0
    while not stop.is_set():
        t = time.time()
        try:
            tick()
            if n % 60 == 0:
                purge()
        except Exception:  # noqa: BLE001 - la boucle doit survivre à toute erreur
            log.exception("collecte")
        n += 1
        stop.wait(max(1, config.POLL_SECONDS - (time.time() - t)))
