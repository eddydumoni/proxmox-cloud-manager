# Proxmox Cloud Manager

[![Vérification](https://github.com/eddydumoni/proxmox-cloud-manager/actions/workflows/ci.yml/badge.svg)](https://github.com/eddydumoni/proxmox-cloud-manager/actions/workflows/ci.yml)
![Python](https://img.shields.io/badge/Python-FastAPI-009688?logo=fastapi&logoColor=white)
![React](https://img.shields.io/badge/React-19-149ECA?logo=react&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-17-4169E1?logo=postgresql&logoColor=white)

Un portail web pour gérer son cloud privé, sur **Proxmox VE**, **VMware vSphere** (ESXi et vCenter) et **Nutanix AHV**. Les machines de tous les hyperviseurs sont réunies au même endroit, et chaque utilisateur peut demander la sienne.

**[Essayer la démo en ligne](https://eddydumoni.github.io/proxmox-cloud-manager/)** : la vraie interface avec un parc fictif, directement dans le navigateur. Aucun compte, aucun serveur derrière.

![Vue d'ensemble](docs/images/accueil.png)

## Fonctions

| Domaine | Ce que fait le portail |
| --- | --- |
| Multi-hyperviseurs | Inventaire commun, connexion testée avant enregistrement, certificat épinglé |
| Vue d'ensemble | Jauges et courbes du parc sur 24 h, carte de charge de chaque nœud |
| Topologie | Carte interactive : hyperviseur, nœud, machine, réseau |
| Machines | Création, clonage, démarrage, arrêt, ressources, migration, suppression |
| Console | Écran de la machine dans le navigateur, sans ouvrir Proxmox |
| Snapshots | Création, restauration, planification avec nombre conservé |
| Sauvegardes | Dernière sauvegarde de chaque machine, retards visibles, lancement manuel (Proxmox) |
| Libre-service | Catalogue d'offres, validation, quotas, durée limitée |
| Supervision | Historique, alertes dans Telegram, ntfy ou webhook, export Prometheus |
| Optimisation | Machines inactives ou surdimensionnées, coût mensuel estimé |
| Sécurité | Trois rôles, secrets chiffrés, journal, protection des machines existantes |

### Selon l'hyperviseur

| | Proxmox VE | ESXi | vCenter | Nutanix |
| --- | :---: | :---: | :---: | :---: |
| Inventaire et mesures | ✅ | ✅ | ✅ | ✅ |
| VM : créer, piloter, supprimer | ✅ | ✅ ¹ | ✅ | ✅ |
| Conteneurs LXC | ✅ | | | |
| Snapshots | ✅ | ✅ ¹ | ✅ | ✅ |
| Clonage | ✅ | | ✅ | ✅ |
| Migration | ✅ | | ✅ | |
| Console et sauvegardes | ✅ | | | |
| **Niveau de vérification** | **API réelle** ² | Simulateur officiel | Simulateur officiel | Imitation seulement ³ |

¹ La licence ESXi gratuite n'autorise que la lecture par l'API.
² Requêtes du connecteur jouées sur un Proxmox VE 9.2 en service. Le portail lui-même n'y a pas encore été relié : voir [les tests](docs/04-tests.md).
³ Jamais essayé sur un vrai cluster Nutanix.

## Démarrage

**Sous Windows, sans Docker :** télécharger `proxmox-cloud-manager.zip` dans [Releases](https://github.com/eddydumoni/proxmox-cloud-manager/releases/latest), le décompresser, puis dans ce dossier :

```powershell
powershell -ExecutionPolicy Bypass -File demarrer.ps1
```

**Avec Docker et PostgreSQL :**

```bash
git clone https://github.com/eddydumoni/proxmox-cloud-manager.git
cd proxmox-cloud-manager
sed -e "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(openssl rand -hex 24)/" \
    -e "s/^PCM_SECRET_KEY=.*/PCM_SECRET_KEY=$(openssl rand -hex 32)/" .env.example > .env
docker compose up -d --build
```

Ouvrir ensuite <http://127.0.0.1:8080>. Le premier écran crée le compte administrateur.

## Aperçu

| Topologie | Machines |
| --- | --- |
| ![Topologie](docs/images/topologie.png) | ![Machines en cartes](docs/images/cartes.png) |

| Machines | Libre-service |
| --- | --- |
| ![Machines](docs/images/machines.png) | ![Libre-service](docs/images/libre-service.png) |
| **Machine protégée** | **Optimisation** |
| ![Machine protégée](docs/images/machine-protegee.png) | ![Optimisation](docs/images/optimisation.png) |

> Les captures viennent d'un serveur de rejeu alimenté par les réponses et les mesures d'un vrai Proxmox. Les adresses sont fictives, et les machines `DC0_…` viennent du simulateur vCenter.

## Documentation

| Document | Contenu |
| --- | --- |
| [1. Installation](docs/01-installation.md) | Windows, Docker, jeton Proxmox, HTTPS, mise à jour, dépannage |
| [2. Utilisation](docs/02-utilisation.md) | Chaque écran, avec captures |
| [3. Architecture et sécurité](docs/03-architecture.md) | Fonctionnement interne, choix et limites |
| [4. Tests](docs/04-tests.md) | Ce qui est vérifié, comment, et ce qui ne l'est pas |

## Auteur

Eddy Dumoni, étudiant en Bac+3 Systèmes, Réseaux et Cloud Computing. Projet sous [licence MIT](LICENSE), indépendant de Proxmox, VMware et Nutanix, dont les marques appartiennent à leurs propriétaires.
