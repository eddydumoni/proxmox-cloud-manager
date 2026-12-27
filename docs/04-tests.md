# 4. Tests

## Niveau de preuve

| Élément | Vérifié avec | Résultat |
| --- | --- | --- |
| Requêtes du connecteur Proxmox | **Un Proxmox VE 9.2 en service**, 27 décembre 2026 | Cycle complet réussi, conteneur et VM |
| Connecteur VMware, ESXi et vCenter | [vcsim](https://github.com/vmware/govmomi/tree/main/vcsim), simulateur de govmomi | Cycle complet réussi |
| Connecteur Nutanix | Une imitation écrite pour ce projet | Cycle réussi, **sans valeur de preuve sur un vrai cluster** |
| API, droits, quotas, baux, alertes, console | Tests automatiques, SQLite et PostgreSQL | 18 tests réussis |
| Interface | Parcours complet dans Chromium | Réussi, sans erreur JavaScript |
| Démo publique | Parcours dans Chromium, servie dans un sous-dossier | Réussi, sans aucune requête extérieure |

**Ce qui reste à faire :** relier le portail lui-même à un Proxmox réel avec un jeton. Le portail a été développé sur un poste qui n'a pas accès au réseau du lab, et les VM du lab n'ont pas accès à l'API de leur hyperviseur.

## Essai sur un vrai Proxmox

`tools/requetes.py` produit la liste exacte des requêtes que le connecteur envoie pendant un cycle de vie. Elles ont été jouées depuis une session Proxmox ouverte, sur deux machines créées pour l'occasion, puis supprimées.

![Journal des tâches Proxmox](images/essai-reel-proxmox.png)

| Étape | Conteneur | VM |
| --- | ---: | ---: |
| Création | 87,3 s | 0,9 s |
| Démarrage | 2,3 s | 1,5 s |
| Snapshot, machine en marche | 5,1 s | 12,0 s |
| Console, réponse VNC | reçue | reçue |
| Arrêt | 4,4 s | 0,6 s |
| Restauration du snapshot | 1,5 s | 1,9 s |
| Changement de ressources | 0,2 s | 0,1 s |
| Suppression du snapshot | 1,2 s | 2,0 s |
| Suppression | 1,4 s | 11,8 s |

La création du conteneur comprend l'extraction du modèle depuis un stockage NFS. Le nombre de machines était identique avant et après : dix.

**Défaut trouvé grâce à cet essai :** la liste des ressources de Proxmox affichait encore « en marche » un conteneur arrêté quelques secondes plus tôt. Le portail relit maintenant l'état à la source après chaque action, et le serveur de rejeu reproduit ce retard.

## Lancer les tests

```bash
mkdir -p /tmp/vcsim && curl -fsSL https://github.com/vmware/govmomi/releases/latest/download/vcsim_Linux_x86_64.tar.gz | tar xz -C /tmp/vcsim
cd backend && pip install -r requirements-dev.txt
python -m pytest
```

Ils sont aussi lancés à chaque envoi sur GitHub, avec la construction Docker et le démarrage sous Windows.

## Essayer sans hyperviseur

```bash
python tools/rejeu.py                                       # terminal 1 : Proxmox rejoué sur 127.0.0.1:8006
npm ci --prefix frontend && npm run build --prefix frontend
cd backend && uvicorn app.main:app --port 8080              # terminal 2
```

Le rejeu reprend la forme des réponses et une journée de mesures du lab réel, avec des adresses fictives. Il sert aux tests et aux captures, jamais au portail en service.

Parcours de l'interface, sur une base vide : `python tools/e2e.py http://127.0.0.1:8080 captures` (demande Playwright).

## Démo publique

`npm run demo --prefix frontend` construit dans `frontend/dist-demo` la même interface, avec une API simulée (`frontend/src/demo.ts`). Le parc est fictif, les actions modifient seulement la mémoire du navigateur, et aucun serveur n'est contacté. Ce code n'est pas présent dans la version installée.

Le workflow `demo.yml` la vérifie puis la publie sur GitHub Pages à chaque envoi sur `main`. Une seule préparation : **Settings > Pages > Source : GitHub Actions**.

Vérification locale : `python tools/demo_e2e.py captures` (demande Playwright).
