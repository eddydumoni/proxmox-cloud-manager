# 3. Architecture et sécurité

## Vue générale

```mermaid
flowchart LR
  N[Navigateur<br/>React] -->|HTTPS, WebSocket| A[API<br/>FastAPI]
  A --> B[(PostgreSQL<br/>ou SQLite)]
  C[Collecte<br/>toutes les 60 s] --> B
  A --- C
  A --> P{Connecteurs}
  C --> P
  P -->|REST, jeton| PVE[Proxmox VE]
  P -->|SOAP, pyVmomi| V[ESXi, vCenter]
  P -->|REST v2.0| X[Nutanix Prism Element]
  C --> T[Telegram, ntfy, webhook]
```

## Organisation du code

| Fichier | Rôle |
| --- | --- |
| `backend/app/providers/base.py` | Contrat commun des hyperviseurs et vérification TLS |
| `backend/app/providers/proxmox.py`, `vmware.py`, `nutanix.py` | Un connecteur par hyperviseur |
| `backend/app/core.py` | Inventaire en mémoire, droits, quotas, exécution des opérations |
| `backend/app/collector.py` | Mesures, alertes, baux, snapshots planifiés |
| `backend/app/main.py` | API REST et relais de console. Documentation interactive sur `/api/docs` |
| `backend/app/security.py` | Comptes, sessions, chiffrement |
| `frontend/src` | Interface |

**Ajouter un hyperviseur** revient à écrire une classe qui respecte `Provider`, puis à la déclarer dans `providers/__init__.py`. L'interface affiche seulement les actions présentes dans `features`.

## Vie d'une opération

```mermaid
sequenceDiagram
  Navigateur->>API: Créer « web01 »
  API->>API: Droits, quota, validation
  API-->>Navigateur: Opération n° 12
  API->>Hyperviseur: Création (en arrière-plan)
  loop chaque seconde
    API->>Hyperviseur: État de la tâche ?
    Navigateur->>API: État de l'opération ?
  end
  API->>API: Machine enregistrée avec son propriétaire
  API-->>Navigateur: Terminé, ou message d'erreur réel
```

## Choix techniques

| Choix | Raison |
| --- | --- |
| Donnée absente affichée « inconnue » | Un compte limité ne voit pas tout. Afficher 0 % serait faux |
| Mémoire des VM écartée si vue côté hôte | Sans ballooning, Proxmox renvoie la mémoire du processus, parfois supérieure à 100 %. Cela créerait de fausses alertes |
| État relu à la source après une action | `/cluster/resources` a plusieurs secondes de retard, constaté sur un vrai Proxmox |
| Nom **et** identifiant vérifiés | Proxmox réattribue les identifiants libérés. Sans ce contrôle, une nouvelle machine pourrait hériter des droits d'une ancienne |
| Propriétaire enregistré pendant la création | Une création interrompue laisse une machine identifiable |
| Un seul processus | Les tâches de fond vivent dans l'API. Plus simple, suffisant pour un parc d'entreprise moyen |

## Sécurité

| Risque | Mesure |
| --- | --- |
| Action sur une machine importante | Protection par défaut de tout ce que le portail n'a pas créé |
| Vol de la base | Secrets chiffrés (Fernet), clé hors de la base, mots de passe en scrypt |
| Interception | Certificat vérifié ou épinglé. Aucune option « ignorer le certificat » |
| Secret envoyé à un autre serveur | Changer l'adresse d'une connexion impose de ressaisir le secret |
| Requête depuis un autre site | Cookie `HttpOnly` et `SameSite=Strict`, en-tête obligatoire, origine vérifiée pour la console |
| Force brute | Blocage de 5 minutes après 5 échecs, par compte et adresse |
| Injection dans les options Proxmox | Virgules et signes « = » refusés dans les champs composés |
| Accès à la machine d'un autre | Contrôle du propriétaire à chaque appel, réponse 404 |
| Console détournée | Ticket à usage unique, valable 10 secondes, lié au compte |

## Limites connues

- Pas de double authentification ni de connexion LDAP ou OIDC.
- Derrière un proxy, le journal enregistre l'adresse du proxy.
- Une seule instance à la fois : pas de haute disponibilité du portail.
- Proxmox Backup Server est lu à travers Proxmox, sans gestion directe des magasins de données.
- La console est réservée à Proxmox.
- Nutanix : API v2.0 de Prism Element seulement, sans Prism Central ni API v4.
- Pas de migration de schéma automatique entre versions de la base.
