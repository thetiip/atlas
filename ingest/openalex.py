"""Collecte des données OpenAlex (publications + profils diaspora) pour le Maroc.

Usage :
    python3 ingest/openalex.py            # collecte (utilise le cache data/raw/)
    OPENALEX_API_KEY=xxx python3 ingest/openalex.py --refresh   # ignore le cache

Sortie : data/openalex_snapshot.json (format normalisé, lu par build_db.py)

Les réponses brutes sont mises en cache dans data/raw/ : sans clé API, OpenAlex
accorde un petit budget quotidien partagé par adresse IP, donc on ne refait
jamais une requête déjà faite.
"""
import hashlib
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from config import COUNTRY, MAX_WORKS_PER_THEME, MIN_YEAR, THEMES  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"
SNAPSHOT = ROOT / "data" / "openalex_snapshot.json"
API = "https://api.openalex.org"
REFRESH = "--refresh" in sys.argv
spent = 0.0


def get(path, params):
    """GET OpenAlex avec cache disque et relances."""
    global spent
    params = dict(params)
    key = os.environ.get("OPENALEX_API_KEY")
    url = f"{API}/{path}?{urllib.parse.urlencode(params, safe=':|,!>')}"
    cache = RAW / (hashlib.sha1(url.encode()).hexdigest()[:20] + ".json")
    if cache.exists() and not REFRESH:
        return json.loads(cache.read_text())
    full = url + (f"&api_key={key}" if key else "")
    for attempt in range(4):
        try:
            req = urllib.request.Request(full, headers={"User-Agent": "competences-maroc-poc/0.1"})
            with urllib.request.urlopen(req, timeout=60) as r:
                data = json.loads(r.read())
            break
        except urllib.error.HTTPError as e:
            body = e.read().decode(errors="replace")[:300]
            if e.code == 429 or e.code >= 500:
                time.sleep(2 * (attempt + 1))
                continue
            raise SystemExit(f"Erreur OpenAlex {e.code} sur {url}\n{body}")
        except urllib.error.URLError:
            time.sleep(2 * (attempt + 1))
    else:
        raise SystemExit(f"Échec répété sur {url}")
    spent += data.get("meta", {}).get("cost_usd") or 0
    cache.write_text(json.dumps(data))
    return data


def abstract_from_index(inv):
    if not inv:
        return ""
    pos = {}
    for word, idxs in inv.items():
        for i in idxs:
            pos[i] = word
    return " ".join(pos[i] for i in sorted(pos))


def short(oa_id):
    return oa_id.rsplit("/", 1)[-1] if oa_id else None


def fetch_works(theme_key, theme):
    print(f"→ Publications « {theme['label']} » (affiliation {COUNTRY}, ≥ {MIN_YEAR})")
    filt = (f"authorships.institutions.country_code:{COUNTRY},"
            f"publication_year:>{MIN_YEAR - 1},"
            f"title_and_abstract.search:{theme['query']}")
    select = ("id,doi,title,publication_year,cited_by_count,type,authorships,"
              "primary_topic,abstract_inverted_index")
    works, page = [], 1
    while len(works) < MAX_WORKS_PER_THEME:
        # pagination par numéro de page (le curseur exige une clé API)
        data = get("works", {"filter": filt, "select": select, "per_page": 200, "page": page})
        works.extend(data["results"])
        print(f"   {len(works)} / {data['meta']['count']}")
        if len(data["results"]) < 200:
            break
        page += 1
    return works[:MAX_WORKS_PER_THEME]


def years_span(aff):
    ys = aff.get("years") or []
    return (min(ys), max(ys)) if ys else (None, None)


# Homonymes : OpenAlex confond régulièrement l'INRA marocain avec l'INRA français et le CNRST
# avec le CNRS. Une affiliation à ces seules institutions n'est donc PAS une preuve suffisante.
AMBIGUOUS_MA = {"Institut National de la Recherche Agronomique",
                "Centre National pour la Recherche Scientifique et Technique (CNRST)"}


def diaspora_evidence(author):
    """Heuristique transparente : carrière démarrée au Maroc puis poursuivie à l'étranger.

    On ne se base JAMAIS sur le nom de la personne, uniquement sur la trajectoire
    d'affiliations déclarée dans les publications.
    """
    ma, other = [], []
    for aff in author.get("affiliations", []):
        inst = aff["institution"]
        y0, y1 = years_span(aff)
        if y0 is None:
            continue
        if inst.get("country_code") == COUNTRY:
            if inst.get("display_name") not in AMBIGUOUS_MA:
                ma.append((y0, y1, inst))
        else:
            other.append((y0, y1, inst))
    if not ma or not other:
        return None
    first_ma = min(a[0] for a in ma)
    first_other = min(a[0] for a in other)
    last_ma = max(a[1] for a in ma)
    ma_years = sum(a[1] - a[0] + 1 for a in ma)
    # Début de carrière au Maroc (tolérance 1 an) et au moins 2 années d'affiliation marocaine
    if first_ma > first_other + 1 or ma_years < 2:
        return None
    ma_main = sorted(ma, key=lambda a: a[1] - a[0], reverse=True)[0][2]
    now = author.get("last_known_institutions") or [{}]
    # Confiance « élevée » : ≥ 4 ans au Maroc ET première affiliation connue au Maroc.
    # Sinon « moyenne » : peut être un·e alumni étranger·e passé·e par le Maroc
    # -> à confirmer par auto-déclaration.
    confidence = "élevée" if ma_years >= 4 and first_ma <= first_other else "moyenne"
    text = (f"Affilié·e au Maroc ({ma_main['display_name']}, {first_ma}–{last_ma}), "
            f"aujourd'hui : {now[0].get('display_name', '?')} ({now[0].get('country_code', '?')})")
    return text, confidence


def fetch_diaspora(theme_key, topic_ids):
    print(f"→ Diaspora « {THEMES[theme_key]['label']} » ({len(topic_ids)} thématiques OpenAlex)")
    filt = (f"affiliations.institution.country_code:{COUNTRY},"
            f"last_known_institutions.country_code:!{COUNTRY},"
            f"topics.id:{'|'.join(topic_ids)}")
    select = ("id,display_name,orcid,last_known_institutions,affiliations,topics,"
              "works_count,cited_by_count")
    found = []
    for page in (1, 2, 3):
        data = get("authors", {"filter": filt, "select": select, "per_page": 200,
                               "page": page, "sort": "cited_by_count:desc"})
        for a in data["results"]:
            ev = diaspora_evidence(a)
            if ev is not None:
                found.append((a, ev))
        if len(data["results"]) < 200:
            break
    print(f"   {len(found)} profils diaspora retenus (sur {data['meta']['count']} candidats)")
    return found


def fetch_institutions(ids):
    print(f"→ Géolocalisation de {len(ids)} institutions")
    out = {}
    ids = sorted(ids)
    for i in range(0, len(ids), 50):
        chunk = ids[i:i + 50]
        data = get("institutions", {"filter": "openalex:" + "|".join(chunk),
                                    "select": "id,display_name,type,country_code,geo,homepage_url",
                                    "per_page": 50})
        for inst in data["results"]:
            geo = inst.get("geo") or {}
            out[short(inst["id"])] = {
                "name": inst["display_name"], "type": inst.get("type") or "other",
                "country": inst.get("country_code"), "city": geo.get("city"),
                "lat": geo.get("latitude"), "lng": geo.get("longitude"),
                "url": inst.get("homepage_url"),
            }
    return out


def main():
    RAW.mkdir(parents=True, exist_ok=True)
    works, institutions, diaspora = {}, {}, {}
    geo_needed = set()

    for tkey, theme in THEMES.items():
        raw_works = fetch_works(tkey, theme)
        topics = Counter()
        for w in raw_works:
            wid = short(w["id"])
            if w.get("primary_topic"):
                topics[short(w["primary_topic"]["id"])] += 1
            if wid in works:
                works[wid]["themes"].append(tkey)
                continue
            authors = []
            for a in w.get("authorships", []):
                insts = []
                for inst in a.get("institutions", []):
                    iid = short(inst["id"])
                    if not iid:
                        continue
                    insts.append(iid)
                    institutions.setdefault(iid, {
                        "name": inst["display_name"], "type": inst.get("type") or "other",
                        "country": inst.get("country_code")})
                    if inst.get("country_code") == COUNTRY:
                        geo_needed.add(iid)
                if a["author"].get("id"):
                    authors.append({"id": short(a["author"]["id"]), "name": a["author"]["display_name"],
                                    "orcid": a["author"].get("orcid"), "insts": insts})
            works[wid] = {
                "id": wid, "doi": w.get("doi"), "title": w.get("title") or "(sans titre)",
                "year": w.get("publication_year"), "cited": w.get("cited_by_count", 0),
                "type": w.get("type"), "abstract": abstract_from_index(w.get("abstract_inverted_index")),
                "topic": (w.get("primary_topic") or {}).get("display_name"),
                "authors": authors, "themes": [tkey],
            }
        top_topics = [t for t, _ in topics.most_common(10)]
        for a, ev in fetch_diaspora(tkey, top_topics):
            aid = short(a["id"])
            if aid in diaspora:
                diaspora[aid]["themes"].append(tkey)
                continue
            now = a.get("last_known_institutions") or []
            for inst in now:
                iid = short(inst["id"])
                institutions.setdefault(iid, {"name": inst["display_name"],
                                              "type": inst.get("type") or "other",
                                              "country": inst.get("country_code")})
                geo_needed.add(iid)
            diaspora[aid] = {
                "id": aid, "name": a["display_name"], "orcid": a.get("orcid"),
                "works_count": a.get("works_count", 0), "cited": a.get("cited_by_count", 0),
                "current_insts": [short(i["id"]) for i in now],
                "evidence": ev[0], "confidence": ev[1],
                "topics": [t["display_name"] for t in (a.get("topics") or [])[:15]],
                "themes": [tkey],
            }

    for iid, geo in fetch_institutions(geo_needed).items():
        institutions.setdefault(iid, {}).update(geo)

    SNAPSHOT.write_text(json.dumps({
        "generated_at": time.strftime("%Y-%m-%d %H:%M"),
        "works": list(works.values()), "institutions": institutions,
        "diaspora": list(diaspora.values()),
    }, ensure_ascii=False))
    print(f"\n✔ {len(works)} publications, {len(institutions)} institutions, "
          f"{len(diaspora)} profils diaspora → {SNAPSHOT.relative_to(ROOT)}")
    print(f"  Coût OpenAlex de cette exécution : {spent:.4f} $ (hors cache)")


if __name__ == "__main__":
    main()
