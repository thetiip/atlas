# Atlas des compétences du Maroc (POC)

Premier périmètre : **eau & nutrition**. La plateforme est générique : d'autres thèmes (énergie, santé, agritech…) s'ajoutent dans `ingest/config.py`.

Plateforme qui rassemble des compétences aujourd'hui dispersées entre **universités marocaines**, **entreprises**, **recherche publique** et **diaspora**. Elle s'appuie sur leurs publications, projets et brevets pour répondre à deux questions :
**qui travaille déjà sur l'eau et la nutrition au Maroc ?** et **avec qui monter un projet pour accélérer l'innovation ?**

## Démarrage

Il faut seulement Python 3.10 ou plus, sans aucune dépendance à installer.

```bash
./run.sh                 # puis ouvrir http://localhost:8000
PORT=8080 ./run.sh       # autre port
./run.sh --refresh       # recollecte les données sources
```

Variables d'environnement : `HOST` (défaut `127.0.0.1`, poste local uniquement) et `PORT`.

### Fonctionnement

Le site est entièrement statique. Le navigateur télécharge la base SQLite (`static/data/atlas.db.gz`, environ 2 Mo) et l'interroge sur place avec [sql.js](https://sql.js.org) ([static/api.js](static/api.js)). `server.py` ne fait que servir le dossier `static/`.

`python3 ingest/build_db.py` reconstruit `data/platform.db`, puis exporte les fichiers lus par le site dans `static/data/` ([ingest/export_web.py](ingest/export_web.py)). La table des auto-déclarations n'est pas exportée.

### Publication sur GitHub Pages

Le dossier `static/` est publié à chaque push sur `main` ([.github/workflows/pages.yml](.github/workflows/pages.yml)). Pour mettre à jour le site en ligne : reconstruire la base, puis commiter `static/data/`.

### Sécurité

- **Écoute locale par défaut** (`127.0.0.1`).
- **Lecture seule.** Le site n'écrit rien ; le formulaire « Rejoindre » est désactivé.
- **Seul `static/` est servi.** Le code, `data/` et `.env` ne sont pas accessibles. Pas de listing de dossiers.
- **En-têtes de sécurité** : CSP stricte (scripts limités à soi-même, cdnjs et unpkg ; `wasm-unsafe-eval` pour sql.js, pas d'`eval`), `nosniff`, `X-Frame-Options`, `Referrer-Policy`. Sur GitHub Pages, la CSP est portée par une balise `<meta>` dans `index.html`.
- **Bibliothèques** : Leaflet, Chart.js et vis-network chargés avec contrôle d'intégrité (SRI) ; sql.js copié dans `static/vendor/`.
- **Requêtes SQL paramétrées**, paramètres numériques bornés, messages d'erreur génériques.
- **Côté navigateur** : tout le contenu est échappé, et seuls les liens `http(s)` sont acceptés.
- **Fond de carte** : Esri gris clair, sans clé.

### Identité visuelle

Bleu égyptien `#1034A6` (action, donnée principale), bleu pierre `#6F8FA3` (secondaire) et un seul accent ocre `#B8722C`, réservé aux entreprises et aux brevets. Typographie IBM Plex (Sans, Mono, Sans Arabic). Logo : étoile à huit branches du zellige (*khatam*), qui se lit aussi comme une rose des vents ([static/logo.svg](static/logo.svg), version complète [static/logo-full.svg](static/logo-full.svg)).

## Fonctionnalités

| Vue | Rôle |
|---|---|
| **Vue d'ensemble** | Indicateurs, répartition par sous-thème, dynamique annuelle, organisations les plus actives |
| **Thématiques** | Index des sous-thèmes, et une **page par sous-thème** (`/#sous-theme/<thème>/<sous-thème>`) : indicateurs, signaux, dynamique annuelle, organisations marocaines par secteur, expert·es au Maroc et de la diaspora, brevets, projets, publications les plus citées et récentes, sous-thèmes connexes, partenaires internationaux |
| **Carte** | Acteurs géolocalisés au Maroc (par secteur), et lieux de travail de la diaspora dans le monde |
| **Experts** | Annuaire avec recherche plein texte et un score d'expertise (productions, citations, récence) |
| **Réseau** | Graphe des collaborations entre organisations. Les liens orange marquent un projet ou un brevet commun (ponts université–entreprise) |
| **Opportunités** | Matrice sous-thèmes × types d'acteurs, avec des signaux automatiques : transfert inexploité, absence de financement, diaspora mobilisable, domaines en croissance |
| **Constituer une équipe** *(masqué)* | On décrit un défi en français, la plateforme propose une équipe mixte : universités, recherche publique, entreprises, diaspora, et les projets similaires |
| **Publications & brevets** | Publications, brevets et projets filtrables |
| **Rejoindre** *(masqué)* | Auto-déclaration (chercheur·e, startup, diaspora). Onglet masqué tant que modération et consentement ne sont pas en place |

Les filtres **Eau / Nutrition** et **sous-thème** en haut de page s'appliquent à toutes les vues. Chaque vue a un lien direct (`/#map`, `/#experts`, …).

## Sources de données

| Source | Contenu | Statut |
|---|---|---|
| [OpenAlex](https://openalex.org) (CC0) | Publications depuis 2016 avec au moins un auteur affilié au Maroc, plus les profils d'auteurs | **Réel** (800 publications par thème dans la POC) |
| OpenAlex, trajectoires d'auteurs | Diaspora : carrière débutée au Maroc, poste actuel à l'étranger | **Réel**, avec un niveau de confiance |
| [CORDIS](https://cordis.europa.eu/data/) | Projets Horizon 2020 / Horizon Europe eau-nutrition avec partenaires marocains (dont des PME) | **Réel** (39 projets) |
| `maroc_inventors_PCT_complete.xlsx` (PATENTSCOPE + EPO OPS, non versionné ; seul `data/patents_snapshot.json` l'est) | Brevets PCT et dépôts nationaux d'inventeurs marocains | **Réel** : 231 brevets eau/nutrition (104 PCT), 236 inventeurs |
| `data/imports/*.csv` | Vos imports : projets CNRST, PRIMA, INDH, brevets complémentaires… | Modèle : `modele_import.csv.example` |

Les anciens brevets fictifs sont désactivés (`data/demo/brevets_demo.csv.disabled`).

### Règles d'import des brevets

- Homonymes au statut « possible » : **exclus**, comme le prévoit la méthode du fichier.
- Seuls les brevets eau / nutrition sont gardés, repérés par des mots-clés stricts sur le titre. Les engrais (OCP, UM6P, MAScIR) ont leur propre sous-thème, « Fertilisation & nutrition des cultures ».
- **Inventeurs à l'étranger :** le fichier les a présélectionnés sur leur **nom** (« Moroccan or Maghrebi name »). Ce critère n'est ni fiable ni acceptable, donc on ne garde que ceux qui ont un **lien vérifiable** avec le Maroc : un brevet déposé en résidant au Maroc, ou pour un déposant marocain. Parmi les inventeurs étrangers ayant un brevet eau/nutrition, 8 sont gardés et 27 écartés.
- Un inventeur est **rattaché à un profil chercheur existant** quand nom et prénom correspondent à un seul candidat (47 cas). La fiche affiche alors publications **et** brevets.
- Le déposant devient une organisation, fusionnée avec l'existante si possible (OCP SA → OCP Group, MASCIR → MAScIR…). Les personnes physiques déposantes ne sont pas transformées en organisations.
| Auto-déclarations | Saisies via l'onglet « Rejoindre » | Conservées lors des reconstructions |

### Comment la diaspora est détectée (sans jamais utiliser le nom)

Un auteur est retenu si son historique d'affiliations montre une **carrière débutée au Maroc** (au moins 2 ans) et un **poste actuel hors du Maroc**. La confiance est « élevée » s'il a au moins 4 ans au Maroc et que sa première affiliation connue est marocaine. Sinon elle est « moyenne » : il peut s'agir d'un·e alumni étranger·e, à confirmer par auto-déclaration. Ce niveau sert uniquement au classement interne : l'interface affiche seulement « Diaspora » et le parcours factuel.

**Filtres supplémentaires** (appliqués à la construction de la base, dans [ingest/build_db.py](ingest/build_db.py)) :
- **Séjour court écarté.** On ne garde que les profils avec au moins 4 ans au Maroc et une carrière démarrée au Maroc.
- **Retour au pays écarté.** Une personne qui travaille aujourd'hui en Afrique (hors Maroc), au Levant, en Irak ou au Yémen est le plus souvent un·e ancien·ne étudiant·e étranger·e reparti·e chez lui/elle. Elle est donc écartée (`RETURN_ZONE`).
- **Corrections manuelles** dans `data/diaspora_corrections.csv` (colonnes `identifiant` = nom ou identifiant OpenAlex, `decision` = `inclure` ou `exclure`, `note`). Elles priment sur les règles. Relancer ensuite `python3 ingest/build_db.py`.

Aucune règle n'utilise le nom des personnes.

**Piège identifié et corrigé :** OpenAlex confond l'INRA marocain avec l'INRA français, et le CNRST avec le CNRS. Ces deux institutions ne suffisent donc pas, à elles seules, à prouver un lien avec le Maroc (voir `AMBIGUOUS_MA` dans [ingest/openalex.py](ingest/openalex.py)).

### Fusion des sources (rapprochement d'entités)

« UNIVERSITE IBNOU ZOHR A AGADIR » (CORDIS) et « Université Ibn Zohr » (OpenAlex) deviennent **un seul acteur**. Le rapprochement repose sur une similarité de mots significatifs, des équivalences FR↔EN et une règle « deux villes différentes = deux acteurs ». Résultat : 35 des 47 participations marocaines CORDIS sont rattachées à une organisation déjà connue. Les autres sont réellement absentes d'OpenAlex (PME, associations, IRESEN, CRTS).

## Architecture

```
ingest/config.py      référentiel thématique (thèmes, sous-thèmes, mots-clés FR/EN), secteurs, villes
ingest/openalex.py    collecte OpenAlex (avec cache disque dans data/raw/)  -> data/openalex_snapshot.json
ingest/cordis.py      extraction CORDIS (lit directement les .zip)           -> data/cordis_snapshot.json
ingest/patents.py     import des brevets depuis l'Excel PATENTSCOPE/EPO      -> data/patents_snapshot.json
ingest/xlsx.py        lecteur .xlsx minimal (bibliothèque standard)
ingest/build_db.py    fusion, classification, rapprochement, indicateurs     -> data/platform.db (SQLite)
ingest/export_web.py  export pour le site                                   -> static/data/
server.py             serveur local des fichiers statiques (bibliothèque standard Python)
static/api.js         requêtes exécutées dans le navigateur (sql.js)
static/               interface : HTML/CSS/JS, Leaflet, Chart.js, vis-network
```

Routes de `static/api.js` : `subtheme`, `stats`, `experts`, `map`, `graph`, `gaps`, `match`, `outputs`, `person/<id>`, `org/<id>`. Elles acceptent `theme` et `subtheme`.

**Ajouter un thème** (énergie, santé, agritech…) : il suffit d'une entrée dans `THEMES` de `ingest/config.py`, suivie de `./run.sh --refresh`.

## Limites de la POC

- **Corpus plafonné** à 800 publications par thème (environ 16 000 existent pour l'eau). Sans clé API, OpenAlex limite la pagination et le budget quotidien. Avec une clé gratuite (`OPENALEX_API_KEY=…`), on peut monter `MAX_WORKS_PER_THEME` dans `config.py`.
- **Classification par mots-clés** : simple et explicable, mais imparfaite. L'étape suivante serait une classification par embeddings ou LLM.
- **Brevets** : l'extraction couvre les inventeurs repérés via PATENTSCOPE. Les dépôts marocains d'entreprises sans inventeur identifié restent à compléter (OMPIC). Le thème est repéré sur le **titre** seul, et environ 30 brevets restent en « Autre / transversal ». Le rattachement inventeur ↔ chercheur se fait par le nom, avec un risque d'homonymie résiduel. Beaucoup de déposants (PME) n'ont pas de ville et n'apparaissent donc pas sur la carte.
- **Projets nationaux absents** (CNRST/PPR, PRIMA section 2, Al-Khawarizmi, INDH) : import CSV prévu, sources à obtenir auprès des institutions.
- **Entreprises sous-représentées** : elles publient peu. C'est justement ce que montre la matrice « Opportunités », et la raison d'être des brevets, des projets et de l'auto-déclaration.
- **Données personnelles** : les auto-déclarations (avec e-mail) restent dans `data/platform.db` et ne sont jamais exportées vers le site. Une version réelle demanderait consentement, conformité CNDP (loi 09-08), modération et authentification.

## Prochaines étapes suggérées

1. Clé OpenAlex et corpus complet, plus ajout de HAL et Scopus pour les publications francophones.
2. Mise à jour automatique des brevets via EPO OPS, ajout des dépôts OMPIC, et projets nationaux (CNRST, PRIMA).
3. Classification sémantique multilingue (FR/EN/AR) et matching de défis par LLM.
4. Validation des profils diaspora par les intéressé·es, et réseau de « points focaux » par université.
5. Tableau de bord décideurs : suivi des collaborations université–entreprise dans le temps.
