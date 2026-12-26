"""Construit la base SQLite unifiée à partir des différentes sources.

Sources fusionnées :
  - data/openalex_snapshot.json   publications + diaspora      (ingest/openalex.py)
  - data/cordis_snapshot.json     projets UE avec partenaires MA (ingest/cordis.py)
  - data/patents_snapshot.json    brevets PCT + nationaux d'inventeurs marocains (ingest/patents.py)
  - data/imports/*.csv            brevets / projets nationaux (OMPIC, CNRST, PRIMA…)
  - data/demo/*.csv               jeux de démonstration (marqués « démo »)
  - table `declarations`          auto-déclarations faites via la plateforme (conservées)

Usage : python3 ingest/build_db.py
"""
import csv
import json
import re
import sqlite3
import sys
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from config import CITIES, COUNTRY, SECTOR_OF_TYPE, THEMES  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
DB = ROOT / "data" / "platform.db"
OTHER = "Autre / transversal"

SCHEMA = """
DROP TABLE IF EXISTS orgs; DROP TABLE IF EXISTS people; DROP TABLE IF EXISTS outputs;
DROP TABLE IF EXISTS output_people; DROP TABLE IF EXISTS output_orgs; DROP TABLE IF EXISTS tags;
DROP TABLE IF EXISTS person_stats; DROP TABLE IF EXISTS org_stats; DROP TABLE IF EXISTS meta;
CREATE TABLE orgs (id TEXT PRIMARY KEY, name TEXT, sector TEXT, country TEXT, city TEXT,
                   lat REAL, lng REAL, url TEXT, sme INTEGER DEFAULT 0, sources TEXT);
CREATE TABLE people (id TEXT PRIMARY KEY, name TEXT, orcid TEXT, org_id TEXT, country TEXT,
                     profile TEXT,            -- maroc | diaspora | international
                     confidence TEXT, evidence TEXT, works_total INTEGER, cited_total INTEGER,
                     contact TEXT, bio TEXT, source TEXT);
CREATE TABLE outputs (id TEXT PRIMARY KEY, kind TEXT,  -- publication | projet | brevet
                      title TEXT, year INTEGER, url TEXT, abstract TEXT, cited INTEGER,
                      extra TEXT, source TEXT, is_demo INTEGER DEFAULT 0);
CREATE TABLE output_people (output_id TEXT, person_id TEXT, PRIMARY KEY (output_id, person_id));
CREATE TABLE output_orgs (output_id TEXT, org_id TEXT, role TEXT, PRIMARY KEY (output_id, org_id));
-- étiquettes thématiques d'une production OU directement d'une personne (diaspora, déclarations)
CREATE TABLE tags (entity TEXT, entity_id TEXT, theme TEXT, subtheme TEXT);
CREATE INDEX ix_tags ON tags(entity, entity_id); CREATE INDEX ix_tags_t ON tags(theme, subtheme);
CREATE INDEX ix_op ON output_people(person_id); CREATE INDEX ix_oo ON output_orgs(org_id);
CREATE TABLE IF NOT EXISTS declarations (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT,
    name TEXT, email TEXT, profile TEXT, org_name TEXT, sector TEXT, city TEXT, country TEXT,
    themes TEXT, subthemes TEXT, description TEXT, url TEXT);
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
"""


# ---------------------------------------------------------------- utilitaires
def strip_accents(s):
    return "".join(c for c in unicodedata.normalize("NFD", s) if unicodedata.category(c) != "Mn")


STOP = {"universite", "university", "univ", "de", "du", "des", "la", "le", "les", "of", "the",
        "et", "and", "l", "d", "a", "sa", "morocco", "maroc", "in", "en", "for", "pour",
        "s", "sarl", "ste", "societe", "group", "groupe", "company", "inc", "ltd", "llc", "srl",
        "co", "privee", "private"}
# sigles -> nom canonique (mots significatifs)
ALIASES = {"mascir": {"moroccan", "foundation", "advanced", "science", "innovation", "research"},
           "um6p": {"mohamed", "vi", "polytechnique"}, "uir": {"international"}}
CITY_TOKENS = {strip_accents(c) for c in CITIES}
# variantes d'écriture et équivalences FR -> EN (CORDIS écrit en français, OpenAlex souvent en anglais)
SYNONYMS = {"mohammed": "mohamed", "ibnou": "ibn", "ibnu": "ibn", "rech": "recherche",
            "internationale": "international", "internaltionale": "international",
            "morrocan": "moroccan", "1er": "1", "premier": "1", "first": "1", "mediterraneenne": "mediterranean",
            "nationale": "national", "national": "national", "scientifique": "scientific",
            "institut": "institute", "ecole": "school", "superieure": "higher",
            "agronomique": "agronomic", "recherche": "research", "centre": "center"}


def name_tokens(name):
    s = strip_accents(name.lower())
    toks = re.findall(r"[a-z0-9]+", s)
    toks = [SYNONYMS.get(t, t) for t in toks]
    for t in toks:
        if t in ALIASES:
            return set(ALIASES[t])
    return {t for t in toks if t not in STOP and t not in CITY_TOKENS}


def name_cities(name):
    s = " " + " ".join(re.findall(r"[a-z0-9]+", strip_accents(name.lower()))) + " "
    return {c for c in CITY_TOKENS if f" {c} " in s}


class OrgResolver:
    """Rapprochement d'entités : un même acteur cité sous plusieurs noms (OpenAlex, CORDIS, CSV)
    devient une seule organisation. Similarité de Jaccard sur les mots significatifs."""

    def __init__(self):
        self.index = []  # (tokens, villes, org_id, country)

    def add(self, org_id, name, country):
        self.index.append((name_tokens(name), name_cities(name), org_id, country))

    def find(self, name, country, threshold=0.6):
        toks, cities = name_tokens(name), name_cities(name)
        if not toks:
            return None
        best, best_score = None, 0
        for t, cs, oid, c in self.index:
            # deux villes différentes explicitement citées => deux acteurs distincts
            if c != country or not t or (cities and cs and not cities & cs):
                continue
            score = len(toks & t) / len(toks | t)
            if score > best_score:
                best, best_score = oid, score
        return best if best_score >= threshold else None


PARTICLES = {"el", "al", "ben", "ibn", "bin", "ait", "ou", "de", "la", "le", "du", "d", "b"}

# Diaspora : pays de « retour » typiques des étudiant·es étranger·es formé·es au Maroc (Afrique hors
# Maroc, Levant, Irak, Yémen). Une personne qui y travaille aujourd'hui est le plus souvent un·e
# ancien·ne étudiant·e reparti·e chez lui/elle, pas un membre de la diaspora marocaine.
RETURN_ZONE = set("""DZ AO BJ BW BF BI CV CM CF TD KM CG CD CI DJ EG GQ ER SZ ET GA GM GH GN GW KE LS
LR LY MG MW ML MR MU MZ NA NE NG RW ST SN SC SL SO ZA SS SD TZ TG TN UG ZM ZW EH
LB PS IQ YE SY JO""".split())
CORRECTIONS = ROOT / "data" / "diaspora_corrections.csv"


def load_corrections():
    """data/diaspora_corrections.csv : identifiant (OpenAlex ou nom), decision (inclure|exclure), note."""
    out = {}
    if CORRECTIONS.exists():
        with open(CORRECTIONS, encoding="utf-8", newline="") as f:
            for r in csv.DictReader(f):
                key = (r.get("identifiant") or "").strip()
                if key and not key.startswith("#"):
                    out[" ".join(sorted(person_tokens(key))) or key.lower()] = (r.get("decision") or "").strip().lower()
                    out[key.lower()] = out[" ".join(sorted(person_tokens(key))) or key.lower()]
    return out
# Déposant personne physique : « NOM, Prénom », ou 2-3 mots sans aucun terme d'organisation
INDIVIDUAL = re.compile(r"^[A-ZÀ-Ý'\- ]+, [A-ZÀ-Ýa-zà-ÿ][\w\-' ]*$")
ORG_WORDS = re.compile(r"universi|institut|ecole|school|\bste\b|\bs\.?a\.?r?l?\b|\bsa\b|lab|group|centre|"
                       r"center|office|agence|fondation|foundation|company|technolog|solution|maroc|morocc|"
                       r"park|cosmet|pharma|farine|moulin|industr|energ|food|agri|bio|tech|consult|"
                       r"services|systems|international|holding|cooperative|association", re.I)


def is_individual(name):
    n = strip_accents(name)
    if INDIVIDUAL.match(name):
        return True
    words = re.findall(r"[A-Za-z']+", n)
    return 2 <= len(words) <= 3 and not ORG_WORDS.search(n) and not re.search(r"[0-9&(]", n)


def person_tokens(name):
    """Mots significatifs d'un nom de personne (pour rapprocher inventeurs et auteurs)."""
    toks = re.findall(r"[a-z]+", strip_accents((name or "").lower()))
    toks = [SYNONYMS.get(t, t) for t in toks]
    return [t for t in toks if t not in PARTICLES and len(t) > 1]


def display_inventor(name):
    """« EL MESBAHI, Jelloul » -> « Jelloul El Mesbahi »."""
    surname, _, given = name.partition(",")
    given = given.split(",")[0].strip()
    return f"{given} {surname.strip().title()}".strip()


def applicant_sector(name):
    n = strip_accents(name.lower())
    if re.search(r"universi|ecole|school|faculte|institut (superieur|universitaire)|\bens[a-z]*\b|esith|"
                 r"polytechni|universiapolis", n):
        return "Université & école"
    if re.search(r"institut national|centre national|cnrst|inra\b|mascir|foundation|fondation|"
                 r"office national|agence|ministere", n):
        return "Recherche publique & État"
    if re.search(r"hopital|hospital|chu\b|clinique", n):
        return "Santé"
    if re.search(r"association|cooperative", n):
        return "ONG & associations"
    return "Entreprise"


def classify(themes, title, extra_text="", topic=""):
    """Rattache un contenu aux sous-thèmes via mots-clés pondérés (titre > thématique > résumé)."""
    norm = lambda x: strip_accents((x or "").lower())
    title, topic, extra_text = norm(title), norm(topic), norm(extra_text[:1500])
    out = []
    for th in themes:
        scores = {}
        for sub, kws in THEMES[th]["subthemes"].items():
            kws = [norm(k) for k in kws]
            sc = sum(2 * (k in title) + (k in topic) + (k in extra_text) for k in kws)
            if sc:
                scores[sub] = sc
        ranked = sorted(scores.items(), key=lambda x: -x[1])
        picked = [s for s, sc in ranked if sc >= 2][:2] or [s for s, _ in ranked[:1]]
        out += [(th, s) for s in picked] or [(th, OTHER)]
    return out


def themes_in_text(text):
    text = text.lower()
    return [t for t, cfg in THEMES.items()
            if any(k in text for subs in cfg["subthemes"].values() for k in subs)]


# ---------------------------------------------------------------- construction
class Builder:
    def __init__(self, con):
        self.con = con
        self.corrections = load_corrections()
        self.diaspora_excluded = 0
        self.resolver = OrgResolver()
        self.orgs = {}

    def org(self, oid, name, sector, country, city=None, lat=None, lng=None, url=None, sme=False,
            source="", match=True):
        """Ajoute une organisation, ou la fusionne avec une organisation existante équivalente."""
        if match and oid not in self.orgs:
            existing = self.resolver.find(name, country)
            if existing:
                oid = existing
        if oid in self.orgs:
            o = self.orgs[oid]
            o["sources"].add(source)
            for k, v in (("lat", lat), ("lng", lng), ("city", city), ("url", url)):
                if o[k] is None and v:
                    o[k] = v
            o["sme"] = o["sme"] or sme
            return oid
        if lat is None and city and strip_accents(city.lower()) in {strip_accents(c) for c in CITIES}:
            lat, lng = next(v for c, v in CITIES.items() if strip_accents(c) == strip_accents(city.lower()))
        self.orgs[oid] = dict(id=oid, name=name, sector=sector, country=country, city=city,
                              lat=lat, lng=lng, url=url, sme=sme, sources={source})
        self.resolver.add(oid, name, country)
        return oid

    def keep_diaspora(self, pid, name, country, strong=True):
        """Garde-t-on cette personne comme diaspora marocaine ? Correction manuelle d'abord, puis règles."""
        for key in (pid.lower(), " ".join(sorted(person_tokens(name)))):
            if key in self.corrections:
                return self.corrections[key] == "inclure"
        return strong and country not in RETURN_ZONE

    def tag(self, entity, eid, pairs):
        self.con.executemany("INSERT INTO tags VALUES (?,?,?,?)",
                             [(entity, eid, t, s) for t, s in set(pairs)])

    # -- OpenAlex ------------------------------------------------------------
    def load_openalex(self):
        path = ROOT / "data" / "openalex_snapshot.json"
        if not path.exists():
            print("  (pas de snapshot OpenAlex)")
            return
        snap = json.loads(path.read_text())
        insts = snap["institutions"]
        for iid, i in insts.items():
            self.org(iid, i["name"], SECTOR_OF_TYPE.get(i.get("type"), "Autre"), i.get("country"),
                     i.get("city"), i.get("lat"), i.get("lng"), i.get("url"), source="OpenAlex",
                     match=False)
        people = {}
        aff_count = defaultdict(Counter)
        for w in snap["works"]:
            url = w["doi"] or f"https://openalex.org/{w['id']}"
            self.con.execute("INSERT INTO outputs VALUES (?,?,?,?,?,?,?,?,?,0)", (
                w["id"], "publication", w["title"], w["year"], url, w["abstract"][:3000], w["cited"],
                json.dumps({"topic": w["topic"], "type": w["type"]}), "OpenAlex"))
            self.tag("output", w["id"], classify(w["themes"], w["title"], w["abstract"], w["topic"]))
            orgs = set()
            for a in w["authors"]:
                people.setdefault(a["id"], {"name": a["name"], "orcid": a["orcid"], "cited": 0, "n": 0})
                people[a["id"]]["cited"] += w["cited"] or 0
                people[a["id"]]["n"] += 1
                self.con.execute("INSERT OR IGNORE INTO output_people VALUES (?,?)", (w["id"], a["id"]))
                for iid in a["insts"]:
                    orgs.add(iid)
                    aff_count[a["id"]][iid] += 1
            self.con.executemany("INSERT OR IGNORE INTO output_orgs VALUES (?,?,?)",
                                 [(w["id"], o, "auteur") for o in orgs])
        for pid, p in people.items():
            counts = aff_count[pid]
            ma = [i for i, _ in counts.most_common() if insts.get(i, {}).get("country") == COUNTRY]
            main = ma[0] if ma else (counts.most_common(1)[0][0] if counts else None)
            profile = "maroc" if ma else "international"
            self.con.execute("INSERT INTO people VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)", (
                pid, p["name"], p["orcid"], main, insts.get(main, {}).get("country"), profile,
                None, None, p["n"], p["cited"], None, None, "OpenAlex"))
        # Diaspora : écrase / complète les profils
        for d in snap["diaspora"]:
            main = d["current_insts"][0] if d["current_insts"] else None
            if not self.keep_diaspora(d["id"], d["name"], insts.get(main, {}).get("country"),
                                      strong=d["confidence"] == "élevée"):
                self.diaspora_excluded += 1
                continue
            self.con.execute("""INSERT INTO people VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
                ON CONFLICT(id) DO UPDATE SET profile='diaspora', confidence=excluded.confidence,
                evidence=excluded.evidence, org_id=excluded.org_id, country=excluded.country,
                works_total=excluded.works_total, cited_total=excluded.cited_total""", (
                d["id"], d["name"], d["orcid"], main, insts.get(main, {}).get("country"), "diaspora",
                d["confidence"], d["evidence"], d["works_count"], d["cited"], None,
                "Thématiques : " + ", ".join(d["topics"][:8]), "OpenAlex (trajectoire)"))
            self.tag("person", d["id"], classify(d["themes"], " ".join(d["topics"])))
        self.meta["openalex_date"] = snap["generated_at"]
        print(f"  OpenAlex : {len(snap['works'])} publications, {len(people)} auteurs, "
              f"{len(snap['diaspora']) - self.diaspora_excluded} diaspora "
              f"({self.diaspora_excluded} écartés : séjour court ou retour au pays d'origine)")

    # -- CORDIS --------------------------------------------------------------
    def load_cordis(self):
        path = ROOT / "data" / "cordis_snapshot.json"
        if not path.exists():
            print("  (pas de snapshot CORDIS)")
            return
        projects = json.loads(path.read_text())
        merged = 0
        for p in projects:
            self.con.execute("INSERT INTO outputs VALUES (?,?,?,?,?,?,?,?,?,0)", (
                p["id"], "projet", f"{p['acronym']} — {p['title']}", p["year"], p["url"],
                p["abstract"][:3000], None,
                json.dumps({"programme": p["programme"], "start": p["start"], "end": p["end"],
                            "budget": p["budget"], "acronym": p["acronym"]}),
                f"CORDIS ({p['programme']})"))
            self.tag("output", p["id"], classify(p["themes"], p["title"], p["abstract"]))
            for o in p["partners"]:
                before = len(self.orgs)
                oid = self.org(f"CORDIS-{o['cordis_id']}", o["name"].title(),
                               SECTOR_OF_TYPE.get(o["type"], "Autre"), o["country"], o["city"],
                               o["lat"], o["lng"], o["url"], o["sme"], source="CORDIS")
                if len(self.orgs) == before and o["country"] == COUNTRY:
                    merged += 1
                self.con.execute("INSERT OR IGNORE INTO output_orgs VALUES (?,?,?)",
                                 (p["id"], oid, "coordinateur" if o["role"] == "coordinator" else "partenaire"))
        print(f"  CORDIS : {len(projects)} projets ({merged} participations marocaines rattachées "
              f"à une organisation déjà connue)")

    # -- Brevets (extraction PATENTSCOPE / EPO OPS) ------------------------------
    def load_patents(self):
        path = ROOT / "data" / "patents_snapshot.json"
        if not path.exists():
            print("  (pas de snapshot brevets)")
            return
        snap = json.loads(path.read_text())
        # Index des personnes déjà connues (OpenAlex) pour rattacher les inventeurs
        index = defaultdict(set)
        for pid, name in self.con.execute("SELECT id, name FROM people"):
            for t in person_tokens(name):
                index[t].add(pid)
        inventors = {i["name"]: i for i in snap["inventors"]}
        person_of, merged = {}, 0
        for name, inv in inventors.items():
            surname, _, given = name.partition(",")
            keys = person_tokens(surname) + person_tokens(given)[:1]
            cands = set.intersection(*(index.get(k, set()) for k in keys)) if len(keys) >= 2 else set()
            profile = "maroc" if inv["lives_in"] == COUNTRY else "diaspora"
            if profile == "diaspora" and not self.keep_diaspora("", display_inventor(name), inv["lives_in"]):
                profile = "international"
            span = f" ({inv['first_year']}–{inv['last_year']})" if inv.get("first_year") else ""
            bio = (f"Inventeur·rice : {inv.get('pct_total') or 0} demandes PCT, "
                   f"{inv.get('inventions_total') or 0} inventions dans le monde{span}. "
                   f"Principaux déposants : {inv.get('main_applicants') or '—'}")
            if len(cands) == 1:  # rattachement sans ambiguïté à un profil existant
                pid = cands.pop()
                merged += 1
                cur = self.con.execute("SELECT profile, bio FROM people WHERE id=?", (pid,)).fetchone()
                self.con.execute("UPDATE people SET bio=?, source=source || ' + brevets' WHERE id=?",
                                 (((cur["bio"] + " · ") if cur["bio"] else "") + bio, pid))
                if cur["profile"] == "international":
                    self.con.execute("UPDATE people SET profile=?, confidence=?, evidence=? WHERE id=?", (
                        profile, "brevet" if profile == "diaspora" else None,
                        f"Brevets : {inv['evidence']}" if profile == "diaspora" else None, pid))
            else:
                pid = "PAT-" + "-".join(person_tokens(name)) or name
                self.con.execute("INSERT OR IGNORE INTO people VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)", (
                    pid, display_inventor(name), None, None, inv["lives_in"], profile,
                    "brevet" if profile == "diaspora" else None,
                    f"Brevets : {inv['evidence']}" if profile == "diaspora" else None,
                    inv.get("inventions_total"), None, None, bio, "Brevets (PATENTSCOPE/EPO)"))
            person_of[name] = pid
        org_count = defaultdict(Counter)
        for p in snap["patents"]:
            oid_out = p["id"]
            self.con.execute("INSERT INTO outputs VALUES (?,?,?,?,?,?,?,?,?,0)", (
                oid_out, "brevet", p["title"], p["year"], p["url"], "", None,
                json.dumps({"pct": p["pct"], "applicant": p["applicant"],
                            "family_publications": p["family_publications"]}),
                "PATENTSCOPE / EPO OPS" + (" (PCT)" if p["pct"] else " (dépôt national)")))
            self.tag("output", oid_out, classify(p["themes"], p["title"]))
            applicant = p.get("applicant") or ""
            org_id = None
            inv_names = [set(person_tokens(i["name"])) for i in p["inventors"]]
            app_toks = set(person_tokens(applicant))
            individual = is_individual(applicant) or any(
                len(app_toks) >= 2 and (app_toks <= t or t <= app_toks) for t in inv_names)
            if applicant and not individual:
                residences = {i["residence"] for i in p["inventors"]}
                sector = applicant_sector(applicant)
                # Marocain si le nom l'indique, ou entreprise dont tous les inventeurs résident au Maroc
                if p.get("applicant_ma") or (residences == {COUNTRY} and sector == "Entreprise"):
                    country = COUNTRY
                else:
                    country = (sorted(residences - {None, COUNTRY}) or [None])[0]
                cities = name_cities(applicant)
                city = next((c for c in CITIES if strip_accents(c) in cities), None)
                org_id = self.org(f"PAT-ORG-{strip_accents(applicant.lower())}", applicant.title(),
                                  sector, country, city.title() if city else None,
                                  source="Brevets")
                self.con.execute("INSERT OR IGNORE INTO output_orgs VALUES (?,?,?)",
                                 (oid_out, org_id, "déposant"))
            for i in p["inventors"]:
                pid = person_of.get(i["name"])
                if pid:
                    self.con.execute("INSERT OR IGNORE INTO output_people VALUES (?,?)", (oid_out, pid))
                    if org_id:
                        org_count[pid][org_id] += 1
        # organisation principale des nouveaux inventeurs = déposant le plus fréquent
        for pid, cnt in org_count.items():
            self.con.execute("UPDATE people SET org_id=? WHERE id=? AND org_id IS NULL",
                             (cnt.most_common(1)[0][0], pid))
        print(f"  Brevets : {len(snap['patents'])} brevets, {len(inventors)} inventeurs "
              f"({merged} rattachés à un profil chercheur existant)")

    # -- CSV (brevets, projets nationaux, démo) -------------------------------
    def load_csv(self, path, is_demo):
        n = 0
        with open(path, encoding="utf-8", newline="") as f:
            for i, r in enumerate(csv.DictReader(f)):
                kind = r["type"].strip().lower()
                oid = f"{path.stem}-{i}"
                themes = [t.strip() for t in r.get("theme", "").split(";") if t.strip() in THEMES] \
                    or themes_in_text(r["titre"] + " " + r.get("description", ""))
                self.con.execute("INSERT INTO outputs VALUES (?,?,?,?,?,?,?,?,?,?)", (
                    oid, kind, r["titre"], int(r["annee"]) if r.get("annee") else None, r.get("url"),
                    r.get("description", ""), None, json.dumps({"reference": r.get("reference")}),
                    r.get("source") or path.name, int(is_demo)))
                self.tag("output", oid, classify(themes, r["titre"], r.get("description", "")))
                names = [x.strip() for x in r.get("organisations", "").split(";") if x.strip()]
                cities = [x.strip() for x in r.get("villes", "").split(";")]
                sectors = [x.strip() for x in r.get("secteurs", "").split(";")]
                org_ids = []
                for j, name in enumerate(names):
                    org_ids.append(self.org(
                        f"CSV-{strip_accents(name.lower())}", name,
                        sectors[j] if j < len(sectors) and sectors[j] else "Entreprise", COUNTRY,
                        cities[j] if j < len(cities) else None, source=path.name))
                    self.con.execute("INSERT OR IGNORE INTO output_orgs VALUES (?,?,?)",
                                     (oid, org_ids[-1], "titulaire" if kind == "brevet" else "partenaire"))
                for name in [x.strip() for x in r.get("personnes", "").split(";") if x.strip()]:
                    pid = f"CSV-P-{strip_accents(name.lower()).replace(' ', '-')}"
                    self.con.execute("INSERT OR IGNORE INTO people VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)", (
                        pid, name, None, org_ids[0] if org_ids else None, COUNTRY, "maroc",
                        None, None, None, None, None, None, path.name))
                    self.con.execute("INSERT OR IGNORE INTO output_people VALUES (?,?)", (oid, pid))
                n += 1
        print(f"  CSV {path.name} : {n} lignes{' (démo)' if is_demo else ''}")

    # -- Auto-déclarations ------------------------------------------------------
    def load_declarations(self):
        rows = self.con.execute("SELECT * FROM declarations").fetchall()
        for r in rows:
            register_declaration(self.con, dict(r), self)
        if rows:
            print(f"  Auto-déclarations : {len(rows)}")

    def finish(self):
        self.con.executemany("INSERT INTO orgs VALUES (?,?,?,?,?,?,?,?,?,?)", [
            (o["id"], o["name"], o["sector"], o["country"], o["city"], o["lat"], o["lng"], o["url"],
             int(o["sme"]), ", ".join(sorted(s for s in o["sources"] if s))) for o in self.orgs.values()])
        compute_stats(self.con)
        self.con.executemany("INSERT INTO meta VALUES (?,?)", self.meta.items())
        self.con.execute("ANALYZE")


def register_declaration(con, d, builder=None):
    """Transforme une auto-déclaration en acteur de la cartographie (utilisé aussi par le serveur)."""
    country = (d.get("country") or COUNTRY).upper()[:2]
    city = d.get("city") or None
    lat = lng = None
    if city and strip_accents(city.lower()) in {strip_accents(c) for c in CITIES}:
        lat, lng = next(v for c, v in CITIES.items() if strip_accents(c) == strip_accents(city.lower()))
    org_id = None
    if d.get("org_name"):
        if builder:
            org_id = builder.org(f"DECL-ORG-{d['id']}", d["org_name"], d.get("sector") or "Autre",
                                 country, city, lat, lng, d.get("url"), source="Auto-déclaration")
        else:
            res = OrgResolver()
            for oid, name, c in con.execute("SELECT id, name, country FROM orgs"):
                res.add(oid, name, c)
            org_id = res.find(d["org_name"], country)
            if not org_id:
                org_id = f"DECL-ORG-{d['id']}"
                con.execute("INSERT INTO orgs VALUES (?,?,?,?,?,?,?,?,?,?)", (
                    org_id, d["org_name"], d.get("sector") or "Autre", country, city, lat, lng,
                    d.get("url"), 0, "Auto-déclaration"))
    pid = f"DECL-{d['id']}"
    profile = d.get("profile") or ("maroc" if country == COUNTRY else "diaspora")
    con.execute("INSERT OR REPLACE INTO people VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)", (
        pid, d["name"], None, org_id, country, profile,
        "déclarée" if profile == "diaspora" else None,
        "Auto-déclaration sur la plateforme" if profile == "diaspora" else None,
        None, None, "via la plateforme", d.get("description"), "Auto-déclaration"))
    themes = [t for t in (d.get("themes") or "").split(";") if t in THEMES]
    subs = [s for s in (d.get("subthemes") or "").split(";") if s]
    pairs = [(t, s) for t in themes for s in subs if s in THEMES[t]["subthemes"]]
    for t in themes:
        if not any(p[0] == t for p in pairs):
            pairs += classify([t], d.get("description") or "")
    con.execute("DELETE FROM tags WHERE entity='person' AND entity_id=?", (pid,))
    con.executemany("INSERT INTO tags VALUES ('person',?,?,?)", [(pid, t, s) for t, s in set(pairs)])
    if con.execute("SELECT 1 FROM sqlite_master WHERE name='person_tags'").fetchone():  # serveur
        con.execute("DELETE FROM person_tags WHERE person_id=?", (pid,))
        con.executemany("INSERT INTO person_tags VALUES (?,?,?)", [(pid, t, s) for t, s in set(pairs)])
    return pid


def compute_stats(con):
    """Indicateurs pré-calculés : score d'expertise par personne et par organisation."""
    con.executescript("""
    DROP TABLE IF EXISTS person_stats; DROP TABLE IF EXISTS org_stats;
    CREATE TABLE person_stats AS
      SELECT p.id AS person_id,
        COUNT(DISTINCT op.output_id) AS n_outputs,
        COUNT(DISTINCT CASE WHEN o.kind='publication' THEN o.id END) AS n_pubs,
        COUNT(DISTINCT CASE WHEN o.kind='projet' THEN o.id END) AS n_projects,
        COUNT(DISTINCT CASE WHEN o.kind='brevet' THEN o.id END) AS n_patents,
        COALESCE(SUM(o.cited),0) AS cited, MAX(o.year) AS last_year
      FROM people p LEFT JOIN output_people op ON op.person_id=p.id
      LEFT JOIN outputs o ON o.id=op.output_id GROUP BY p.id;
    CREATE UNIQUE INDEX ix_ps ON person_stats(person_id);
    CREATE TABLE org_stats AS
      SELECT g.id AS org_id,
        COUNT(DISTINCT oo.output_id) AS n_outputs,
        COUNT(DISTINCT CASE WHEN o.kind='publication' THEN o.id END) AS n_pubs,
        COUNT(DISTINCT CASE WHEN o.kind='projet' THEN o.id END) AS n_projects,
        COUNT(DISTINCT CASE WHEN o.kind='brevet' THEN o.id END) AS n_patents,
        (SELECT COUNT(*) FROM people p WHERE p.org_id=g.id) AS n_people
      FROM orgs g LEFT JOIN output_orgs oo ON oo.org_id=g.id
      LEFT JOIN outputs o ON o.id=oo.output_id GROUP BY g.id;
    CREATE UNIQUE INDEX ix_os ON org_stats(org_id);
    DROP TABLE IF EXISTS person_tags;
    CREATE TABLE person_tags AS
      SELECT DISTINCT op.person_id, t.theme, t.subtheme FROM output_people op
      JOIN tags t ON t.entity='output' AND t.entity_id=op.output_id
      UNION SELECT entity_id, theme, subtheme FROM tags WHERE entity='person';
    CREATE INDEX ix_pt ON person_tags(theme, subtheme); CREATE INDEX ix_pt2 ON person_tags(person_id);
    """)


def main():
    DB.parent.mkdir(exist_ok=True)
    con = sqlite3.connect(DB)
    con.row_factory = sqlite3.Row
    con.executescript(SCHEMA)
    b = Builder(con)
    b.meta = {}
    print("Construction de la base :")
    b.load_openalex()
    b.load_cordis()
    b.load_patents()
    for folder, demo in ((ROOT / "data" / "imports", False), (ROOT / "data" / "demo", True)):
        for path in sorted(folder.glob("*.csv")) if folder.exists() else []:
            b.load_csv(path, demo)
    b.load_declarations()
    b.finish()
    con.commit()
    c = con.execute
    print(f"✔ {DB.relative_to(ROOT)} : {c('SELECT COUNT(*) FROM orgs').fetchone()[0]} organisations, "
          f"{c('SELECT COUNT(*) FROM people').fetchone()[0]} personnes, "
          f"{c('SELECT COUNT(*) FROM outputs').fetchone()[0]} productions")
    con.close()
    import export_web
    export_web.main()


if __name__ == "__main__":
    main()
