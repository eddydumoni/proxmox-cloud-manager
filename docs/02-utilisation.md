# 2. Utilisation

## Vue d'ensemble

![Vue d'ensemble](images/accueil.png)

Chaque rectangle est une machine. Sa **surface** représente la mémoire attribuée, sa **couleur** la charge du processeur, et des hachures signalent une machine arrêtée. Un clic ouvre la fiche.

- **Ctrl K** : aller directement à une machine ou une page.
- **Œil**, en bas à gauche : mode présentation, qui masque adresses IP, comptes et empreintes avant une capture ou un partage d'écran.
- **Lune** : thème sombre.

## Machines

![Liste des machines](images/machines.png)

### Fiche d'une machine

![Machine protégée](images/machine-protegee.png)

La fiche réunit l'activité, la configuration, les snapshots et la gestion. Au premier branchement d'un Proxmox, ses dernières 24 heures de mesures sont reprises : les courbes sont utilisables tout de suite.

**Protection.** Par défaut, le portail ne peut ni arrêter, ni modifier, ni supprimer une machine qu'il n'a pas créée. Il peut seulement en prendre un snapshot, la sauvegarder et ouvrir sa console. Un administrateur peut lever cette protection dans **Hyperviseurs > Modifier**.

### Créer une machine

![Création](images/creation.png)

Seuls les modèles, stockages et réseaux réellement autorisés au compte sont proposés. Un réseau relié à une carte physique est signalé, et un réseau isolé est choisi en premier.

| Choix | Usage |
| --- | --- |
| Conteneur | Service Linux léger. Demande un mot de passe ou une clé SSH |
| VM vide | Installation depuis une image ISO, à terminer dans la console |
| Depuis un modèle | Clone complet d'une VM préparée. Visible si l'hyperviseur contient un modèle |

### Snapshots

![Snapshots](images/snapshots.png)

Prendre un snapshot avant chaque mise à jour. **Restaurer** efface tout ce qui a changé depuis.

### Supprimer

La machine doit être arrêtée et son nom saisi en entier. La suppression efface aussi ses disques et ses snapshots.

## Libre-service

![Libre-service](images/libre-service.png)

1. L'administrateur publie une **offre** : taille, modèle, réseau, durée maximale.
2. L'utilisateur demande une machine et choisit son accès.
3. Un opérateur accepte ou refuse, sauf si l'offre ne demande pas de validation.
4. La machine est créée et apparaît chez l'utilisateur, qui ne voit que les siennes.

![Vue d'un utilisateur](images/vue-utilisateur.png)

À la fin de la durée prévue, la machine est **arrêtée, jamais supprimée**. Un opérateur peut prolonger le bail.

## Protection

![Protection](images/protection.png)

- **Snapshots planifiés :** les plus anciens sont supprimés au-delà du nombre choisi. Les snapshots pris à la main ne sont jamais touchés.
- **Sauvegardes :** les machines sans sauvegarde, ou dont la dernière a plus de 7 jours, ressortent. Un Proxmox Backup Server déclaré comme stockage dans Proxmox est pris en compte.

Un snapshot reste sur le même disque que la machine : il ne remplace pas une sauvegarde.

## Optimisation

![Optimisation](images/optimisation.png)

Les conseils reposent uniquement sur les mesures enregistrées, sur 7 jours au plus. En dessous d'une heure de mesures, aucun conseil n'est donné. Une machine « inactive » peut être indispensable, comme un contrôleur de domaine : vérifier son rôle avant d'agir.

Le coût mensuel utilise les tarifs saisis par l'administrateur. Aucun prix n'est fourni par défaut.

## Alertes

![Alertes](images/alertes.png)

Six règles sont actives dès le départ. Pour les recevoir dans **Telegram** : créer un bot avec `@BotFather`, lui écrire une première fois, puis saisir son jeton et l'identifiant de discussion. Un message de test part avant l'enregistrement.

## Administration

![Opérations](images/operations.png)

| Rôle | Droits |
| --- | --- |
| Utilisateur | Ses machines et le catalogue, dans la limite de ses quotas |
| Opérateur | Tout le parc, les demandes, les snapshots planifiés |
| Administrateur | En plus : hyperviseurs, comptes, offres, règles d'alerte, journal |

Le journal conserve un an de connexions et d'actions, avec leur auteur et son adresse.
