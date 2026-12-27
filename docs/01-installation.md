# 1. Installation

## Où installer le portail

La machine qui héberge le portail doit pouvoir joindre l'API de l'hyperviseur. À vérifier **avant** l'installation :

```bash
curl -k -m 5 -o /dev/null -w "%{http_code}\n" https://ADRESSE_PROXMOX:8006
```

| Résultat | Signification |
| --- | --- |
| `200` | L'accès est ouvert |
| `000` | Un pare-feu ou le routage bloque. Installer le portail ailleurs, ou demander l'ouverture à l'administrateur réseau |

Il est courant que les VM ne puissent pas joindre l'interface d'administration de leur propre hyperviseur : c'est une bonne pratique de cloisonnement. Dans ce cas, le poste d'administration est le bon endroit.

## Windows, sans Docker

Prérequis : Python 3.11 ou plus (`winget install Python.Python.3.13`).

1. Télécharger `proxmox-cloud-manager.zip` dans [Releases](https://github.com/eddydumoni/proxmox-cloud-manager/releases/latest) et le décompresser.
2. Ouvrir PowerShell dans le dossier, puis lancer :

```powershell
powershell -ExecutionPolicy Bypass -File demarrer.ps1
```

Le navigateur s'ouvre sur <http://127.0.0.1:8080>. Le portail n'est accessible que depuis ce PC. Les données (SQLite) et la clé de chiffrement sont dans le dossier `data`.

La collecte et les snapshots planifiés s'arrêtent quand la fenêtre est fermée. Pour un usage continu, préférer Docker.

## Docker et PostgreSQL

```bash
git clone https://github.com/eddydumoni/proxmox-cloud-manager.git
cd proxmox-cloud-manager
sed -e "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(openssl rand -hex 24)/" \
    -e "s/^PCM_SECRET_KEY=.*/PCM_SECRET_KEY=$(openssl rand -hex 32)/" .env.example > .env
chmod 600 .env
docker compose up -d --build
docker compose ps
```

Les deux services doivent être `healthy`. **Conserver `PCM_SECRET_KEY` en lieu sûr :** sans elle, les secrets des hyperviseurs sont illisibles.

### Accès depuis d'autres postes

Par défaut, le portail n'écoute que sur la machine locale. Pour l'ouvrir, placer un proxy HTTPS devant et mettre `PCM_COOKIE_SECURE=1`. Exemple Nginx :

```nginx
location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
}
```

Les deux dernières lignes sont nécessaires à la console.

## Premier démarrage

![Premier démarrage](images/connexion.png)

Choisir un identifiant et un mot de passe de 12 caractères au minimum. Il n'y a **aucun mot de passe par défaut**, et cet écran se ferme dès qu'un compte existe.

## Connecter Proxmox

### 1. Créer le jeton

Dans Proxmox : **Centre de données > Jetons d'API > Ajouter**.

| Champ | Valeur |
| --- | --- |
| Utilisateur | Le compte qui possède les droits |
| ID de jeton | `pcm` |
| Séparation des privilèges | Décochée : le jeton hérite des droits du compte |
| Expiration | Une date, de préférence |

Le secret ne s'affiche qu'**une seule fois**.

Avec un accès administrateur à Proxmox, un compte dédié et limité à un pool est préférable :

```bash
pveum user add portail@pve
pveum aclmod /pool/MON_POOL -user portail@pve -role PVEVMAdmin
pveum aclmod /storage/local-lvm -user portail@pve -role PVEDatastoreUser
pveum aclmod /storage/local -user portail@pve -role PVEDatastoreUser
pveum aclmod /sdn/zones/localnetwork -user portail@pve -role PVESDNUser
pveum user token add portail@pve pcm --privsep 0
```

### 2. L'ajouter au portail

**Hyperviseurs > Connecter un hyperviseur**, puis renseigner l'adresse, `utilisateur@domaine!pcm` et le secret. Indiquer le **pool** si le compte est limité à un pool : Proxmox refuse sinon toute création.

![Approbation du certificat](images/certificat.png)

Le certificat de Proxmox est auto-signé : le portail affiche son empreinte. La comparer avec **nœud > Système > Certificats** avant d'approuver. Ensuite, seul ce certificat est accepté.

## Connecter VMware ou Nutanix

| | Adresse | Compte | À savoir |
| --- | --- | --- | --- |
| ESXi | L'hôte, port 443 | `root` ou un compte dédié | Licence gratuite : lecture seule |
| vCenter | Le vCenter, port 443 | `compte@vsphere.local` | Clonage et migration disponibles |
| Nutanix | Prism **Element**, port 9440 | Compte Prism | Prism Central n'est pas géré |

## Prometheus

Définir `PCM_METRICS_TOKEN` dans `.env`, relancer, puis ajouter à Prometheus :

```yaml
- job_name: proxmox-cloud-manager
  authorization: { credentials: LE_JETON }
  static_configs: [{ targets: ["ADRESSE_DU_PORTAIL:8080"] }]
```

Métriques : `pcm_up`, `pcm_guest_running`, `pcm_guest_cpu_percent`, `pcm_guest_memory_percent`, `pcm_guest_disk_percent`, `pcm_storage_used_percent`.

## Sauvegarder et mettre à jour

```bash
docker compose exec -T db pg_dump -U pcm pcm > pcm-$(date +%F).sql   # sauvegarde, à garder avec .env
git pull && docker compose up -d --build                             # mise à jour
```

## Réglages

| Variable | Défaut | Rôle |
| --- | --- | --- |
| `PCM_POLL_SECONDS` | 60 | Intervalle de lecture des hyperviseurs |
| `PCM_RETENTION_DAYS` | 14 | Durée de conservation des mesures |
| `PCM_SESSION_HOURS` | 12 | Durée d'une session |
| `PCM_COOKIE_SECURE` | 0 | À mettre à 1 en HTTPS |

Avec Docker, les variables absentes de `compose.yml` sont à y ajouter dans `environment`.

## Dépannage

| Message | Cause et solution |
| --- | --- |
| `ne répond pas (pare-feu ou mauvaise adresse)` | Refaire le test `curl` du début de cette page depuis la machine du portail |
| `jeton API refusé` | Identifiant incomplet (`utilisateur@domaine!nom`), secret erroné ou jeton expiré |
| `403 : Permission check failed (/vms/…, VM.Allocate)` | Le champ **pool** est vide ou faux |
| `Le certificat a changé` | Certificat renouvelé, ou interception. Vérifier l'empreinte sur Proxmox avant d'approuver |
| `Charge du nœud non communiquée` | Le compte n'a pas `Sys.Audit`. Sans conséquence sur les machines |
| Mémoire « usage inconnu » sur une VM | La VM n'envoie pas ses statistiques. Installer `qemu-guest-agent` et le pilote de ballooning |
| Mot de passe administrateur perdu | Aucun contournement par l'interface. Le remplacer en base ou repartir d'une base vide |
