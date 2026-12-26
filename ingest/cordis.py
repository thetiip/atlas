"""Extraction des projets européens (CORDIS) impliquant des partenaires marocains.

Source ouverte : https://cordis.europa.eu/data/  (Horizon 2020 + Horizon Europe)

Usage :
    python3 ingest/cordis.py --download   # télécharge les archives (~95 Mo)
    python3 ingest/cordis.py              # extrait -> data/cordis_snapshot.json

Seuls les projets eau / nutrition avec au moins un partenaire marocain sont gardés.
"""
import csv
import io
import json
import re
import sys
import urllib.request
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from config import COUNTRY, THEMES  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
DIR = ROOT / "data" / "cordis"
OUT = ROOT / "data" / "cordis_snapshot.json"
DUMPS = {"he": "cordis-HORIZONprojects-csv.zip", "h2020": "cordis-h2020projects-csv.zip"}
PROGRAMME = {"he": "Horizon Europe", "h2020": "Horizon 2020"}
# Type d'activité CORDIS -> type OpenAlex (pour réutiliser le même référentiel de secteurs)
ACTIVITY = {"HES": "education", "PRC": "company", "REC": "facility", "PUB": "government",
            "OTH": "nonprofit"}
# Mots-clés de pré-filtrage (la classification fine en sous-thèmes est faite par build_db)
THEME_RX = {
    "eau": re.compile(r"\b(water|irrigat\w*|groundwater|wastewater|desalinat\w*|drought|aquifer|"
                      r"hydrolog\w*|watershed)\b", re.I),
    "nutrition": re.compile(r"\b(nutrition\w*|malnutrition|food|diet\w*|micronutrient\w*|"
                            r"obesity|agri-?food)\b", re.I),
}
csv.field_size_limit(10 ** 9)


def download():
    DIR.mkdir(parents=True, exist_ok=True)
    for key, name in DUMPS.items():
        zpath = DIR / f"{key}.zip"
        print(f"Téléchargement {name}…")
        urllib.request.urlretrieve(f"https://cordis.europa.eu/data/{name}", zpath)


def read(zpath, member):
    """Lit un CSV directement dans l'archive (pas besoin de décompresser ~360 Mo)."""
    with zipfile.ZipFile(zpath) as z, z.open(member) as raw:
        yield from csv.DictReader(io.TextIOWrapper(raw, encoding="utf-8", newline=""), delimiter=";")


def main():
    if "--download" in sys.argv:
        download()
    projects = []
    for key in DUMPS:
        zpath = DIR / f"{key}.zip"
        if not zpath.exists():
            raise SystemExit(f"{zpath} absent : lancez d'abord `python3 ingest/cordis.py --download`")
        orgs_by_project = {}
        for o in read(zpath, "organization.csv"):
            orgs_by_project.setdefault(o["projectID"], []).append(o)
        ma_projects = {pid for pid, os_ in orgs_by_project.items()
                       if any(o["country"] == COUNTRY for o in os_)}
        for p in read(zpath, "project.csv"):
            if p["id"] not in ma_projects:
                continue
            text = " ".join([p["title"], p["objective"], p["keywords"]])
            themes = [t for t, rx in THEME_RX.items() if rx.search(text)]
            if not themes:
                continue
            partners = []
            for o in orgs_by_project[p["id"]]:
                lat = lng = None
                if o["geolocation"] and "," in o["geolocation"]:
                    lat, lng = (float(x) for x in o["geolocation"].split(",")[:2])
                partners.append({
                    "cordis_id": o["organisationID"], "name": o["name"].strip(),
                    "country": o["country"], "city": o["city"].title(), "lat": lat, "lng": lng,
                    "type": ACTIVITY.get(o["activityType"], "other"), "sme": o["SME"] == "true",
                    "role": o["role"], "url": o["organizationURL"],
                    "contribution": o["ecContribution"],
                })
            projects.append({
                "id": f"CORDIS-{p['id']}", "acronym": p["acronym"], "title": p["title"],
                "year": int(p["startDate"][:4]) if p["startDate"] else None,
                "start": p["startDate"], "end": p["endDate"],
                "programme": PROGRAMME[key], "abstract": p["objective"],
                "budget": p["totalCost"], "url": f"https://cordis.europa.eu/project/id/{p['id']}",
                "themes": themes, "partners": partners,
            })
    OUT.write_text(json.dumps(projects, ensure_ascii=False))
    n_ma = sum(1 for p in projects for o in p["partners"] if o["country"] == COUNTRY)
    print(f"✔ {len(projects)} projets eau/nutrition avec partenaires marocains "
          f"({n_ma} participations marocaines) → {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
