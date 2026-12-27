"""Parcours de la démo publique, servie dans un sous-dossier comme sur GitHub Pages (voir docs/04-tests.md)."""
import functools
import http.server
import sys
import tempfile
import threading
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT, OUT = Path(__file__).resolve().parents[1], Path(sys.argv[1])
OUT.mkdir(parents=True, exist_ok=True)
site = Path(tempfile.mkdtemp())
(site / "proxmox-cloud-manager").symlink_to(ROOT / "frontend" / "dist-demo")


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_): ...


srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=site))
threading.Thread(target=srv.serve_forever, daemon=True).start()
BASE = f"http://127.0.0.1:{srv.server_port}/proxmox-cloud-manager/"
errors, outside = [], []


def shot(p, n):
    p.wait_for_timeout(800)
    p.screenshot(path=OUT / f"{n}.png")


def done(p, title):
    expect(p.locator(".toast.ok", has_text=title)).to_be_visible(timeout=20000)


with sync_playwright() as pw:
    b = pw.chromium.launch()
    c = b.new_context(viewport={"width": 1440, "height": 900}, locale="fr-FR", timezone_id="Europe/Paris", color_scheme="dark")
    p = c.new_page()
    p.on("pageerror", lambda e: errors.append(str(e)))
    p.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    p.on("request", lambda r: outside.append(r.url) if not r.url.startswith((BASE, "data:")) else None)
    p.goto(BASE)
    expect(p.get_by_role("heading", name="Vue d'ensemble")).to_be_visible()
    shot(p, "accueil")
    p.screenshot(path=OUT / "accueil-entier.png", full_page=True)
    p.get_by_role("button", name="Mémoire", exact=True).click()
    shot(p, "accueil-memoire")
    p.get_by_role("link", name="Topologie").click()
    expect(p.locator(".topo.net").first).to_be_visible()
    p.screenshot(path=OUT / "topologie-entier.png", full_page=True)
    p.get_by_label("Hyperviseur").select_option(label="Proxmox Siège")
    p.locator(".topo.guest", has_text="web-01").hover()
    expect(p.locator(".topo.lit")).to_have_count(4)
    shot(p, "topologie")
    p.get_by_role("link", name="Machines", exact=True).click()
    shot(p, "machines")
    p.get_by_role("button", name="Mémoire").click()
    expect(p.locator("tbody tr").first).to_contain_text("siem")
    p.get_by_title("Cartes").click()
    shot(p, "cartes")
    p.get_by_title("Tableau").click()
    row = p.locator("tbody tr", has_text="runner-01")
    row.get_by_title("Console").click()
    p.get_by_label("Commande").fill("uptime")
    p.get_by_label("Commande").press("Enter")
    expect(p.locator(".term")).to_contain_text("load average")
    p.locator(".console").get_by_role("button", name="Fermer").click()
    shot(p, "fiche")
    p.locator(".drawer").get_by_role("button", name="Snapshot", exact=True).click()
    p.get_by_role("button", name="Prendre le snapshot").click()
    done(p, "Snapshot de runner-01")
    p.keyboard.press("Escape")
    p.goto(BASE + "#machines/nouvelle")
    p.get_by_label("Nom").fill("essai-demo")
    p.get_by_label("Mot de passe root").fill("motdepasse")
    expect(p.get_by_label("Réseau")).to_have_value("LAN")
    p.get_by_role("button", name="Créer la machine").click()
    done(p, "Création de essai-demo")
    expect(p.get_by_role("button", name="essai-demo")).to_be_visible(timeout=20000)
    p.goto(BASE + "#catalogue")
    p.get_by_role("button", name="Accepter").click()
    expect(p.get_by_role("cell", name="Prête")).to_have_count(2, timeout=20000)
    shot(p, "catalogue")
    for page in ("protection", "optimisation", "alertes", "hyperviseurs", "administration"):
        p.goto(BASE + "#" + page)
        shot(p, page)
    p.get_by_title("Couleurs de l'interface").click()
    p.get_by_role("button", name="Océan").click()
    shot(p, "couleurs")
    p.keyboard.press("Escape")
    p.get_by_role("button", name="Utilisateur", exact=True).click()
    expect(p.get_by_role("heading", name="Mes machines")).to_be_visible()
    expect(p.get_by_role("button", name="site-alice")).to_be_visible()
    expect(p.get_by_role("button", name="web-01")).to_have_count(0)
    shot(p, "utilisateur")
    for a in ("ocean", "prune", "ardoise", "foret"):
        for t in ("light", "dark"):
            x = b.new_context(viewport={"width": 1440, "height": 900}, locale="fr-FR", timezone_id="Europe/Paris").new_page()
            x.add_init_script(f"localStorage.setItem('pcm-accent','{a}');localStorage.setItem('pcm-theme','{t}')")
            x.goto(BASE)
            shot(x, f"theme-{a}-{t}")
            x.context.close()
    p.get_by_title("Se déconnecter").click()
    expect(p.get_by_text("Démo publique")).to_be_visible()
    shot(p, "connexion")
    p.get_by_role("button", name="Se connecter").click()
    expect(p.get_by_role("heading", name="Vue d'ensemble")).to_be_visible()
    m = b.new_context(viewport={"width": 390, "height": 800}, locale="fr-FR").new_page()
    m.goto(BASE)
    for page in ("accueil", "topologie", "machines", "catalogue"):
        m.goto(BASE + "#" + page)
        shot(m, "mobile-" + page)
        assert m.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"débordement sur mobile : {page}"
    b.close()
errors += [f"requête vers l'extérieur : {u}" for u in outside]
print("Démo : parcours réussi" if not errors else "\n".join(errors))
sys.exit(bool(errors))
