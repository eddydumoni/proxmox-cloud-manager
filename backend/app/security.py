"""Mots de passe, sessions, chiffrement des secrets et contrôle des rôles."""
import base64
import hashlib
import hmac
import os
import secrets
import time
from collections import defaultdict

from cryptography.fernet import Fernet
from fastapi import Depends, HTTPException, Request
from sqlalchemy import select

from . import config
from .db import Audit, Login, Session, User, now

COOKIE = "pcm_session"
LEVEL = {"user": 0, "operator": 1, "admin": 2}


def _key() -> bytes:
    if config.SECRET_KEY:
        return base64.urlsafe_b64encode(hashlib.sha256(config.SECRET_KEY.encode()).digest())
    path = config.DATA / "secret.key"
    if not path.exists():
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "wb") as f:
            f.write(Fernet.generate_key())
    return path.read_bytes().strip()


_fernet = Fernet(_key())


def encrypt(text: str) -> str:
    return _fernet.encrypt(text.encode()).decode()


def decrypt(token: str) -> str:
    return _fernet.decrypt(token.encode()).decode()


def hash_password(pw: str) -> str:
    salt = secrets.token_bytes(16)
    h = hashlib.scrypt(pw.encode(), salt=salt, n=2**14, r=8, p=1)
    return f"{salt.hex()}${h.hex()}"


def check_password(pw: str, stored: str) -> bool:
    salt, h = stored.split("$")
    return hmac.compare_digest(hashlib.scrypt(pw.encode(), salt=bytes.fromhex(salt), n=2**14, r=8, p=1).hex(), h)


_DUMMY = hash_password(secrets.token_hex(8))
_fails: dict[str, list[float]] = defaultdict(list)


def login(username: str, password: str, ip: str) -> tuple[str, User]:
    """Vérifie le compte ; 5 échecs par adresse et par compte bloquent 5 minutes."""
    key = f"{ip}|{username.lower()}"
    _fails[key] = [t for t in _fails[key] if t > time.time() - 300]
    if len(_fails[key]) >= 5:
        raise HTTPException(429, "Trop d'essais. Réessaie dans 5 minutes.")
    with Session.begin() as s:
        u = s.scalar(select(User).where(User.username == username))
        good = check_password(password, u.password if u else _DUMMY)
        if not (u and good and u.active):
            _fails[key].append(time.time())
            raise HTTPException(401, "Identifiant ou mot de passe incorrect.")
        _fails.pop(key, None)
        raw = secrets.token_urlsafe(32)
        s.add(Login(token=_h(raw), user_id=u.id, expires=now() + config.SESSION_HOURS * 3600))
        return raw, u


def _h(raw: str) -> str:
    return hashlib.sha256(raw.encode()).hexdigest()


def user_from_cookie(raw: str | None) -> User | None:
    if not raw:
        return None
    with Session() as s:
        row = s.get(Login, _h(raw))
        if not row or row.expires < now():
            return None
        u = s.get(User, row.user_id)
        return u if u and u.active else None


def logout(raw: str | None):
    if raw:
        with Session.begin() as s:
            if row := s.get(Login, _h(raw)):
                s.delete(row)


def current(request: Request) -> User:
    # En plus de SameSite=Strict : un formulaire d'un autre site ne peut pas poser cet en-tête.
    if request.method not in ("GET", "HEAD") and request.headers.get("x-pcm") != "1":
        raise HTTPException(403, "En-tête X-PCM manquant.")
    u = user_from_cookie(request.cookies.get(COOKIE))
    if not u:
        raise HTTPException(401, "Connexion requise.")
    return u


def need(role: str):
    def dep(u: User = Depends(current)) -> User:
        if LEVEL[u.role] < LEVEL[role]:
            raise HTTPException(403, "Droits insuffisants.")
        return u

    return dep


def audit(user: str, action: str, target: str = "", request: Request | None = None):
    with Session.begin() as s:
        s.add(Audit(username=user, action=action, target=target[:200],
                    ip=request.client.host if request and request.client else ""))
