"""Import des brevets d'inventeurs marocains (extraction PATENTSCOPE + EPO OPS au format Excel).

Usage :
    python3 ingest/patents.py [chemin.xlsx]     # défaut : maroc_inventors_PCT_complete.xlsx
Sortie : data/patents_snapshot.json (lu par build_db.py)

Règles appliquées :
  - statut « possible » (homonyme sans lien) : exclu, comme le prévoit la méthode du fichier ;
  - seuls les brevets eau / nutrition sont gardés (mots-clés stricts sur le titre) ;
  - inventeurs résidant au Maroc : tous gardés ;
  - inventeurs à l'étranger : le fichier les a présélectionnés sur leur NOM, ce qui n'est ni
    fiable ni acceptable comme critère. On ne garde que ceux qui ont un lien vérifiable avec le
    Maroc : au moins un brevet déposé en résidant au Maroc, ou pour un déposant marocain.
"""
import json
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from xlsx import read_sheets  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
DEFAULT = ROOT / "maroc_inventors_PCT_complete.xlsx"
OUT = ROOT / "data" / "patents_snapshot.json"

THEME_RX = {
    "eau": re.compile(
        r"\b(water|waters|eau|eaux|irrigat\w*|desalinat\w*|dessal\w*|waste-?water\w*|effluent\w*|"
        r"sewage|aquifer\w*|groundwater|potable|drinking|hydroponic\w*|rainwater|brackish)\b", re.I),
    "nutrition": re.compile(
        r"\b(food\w*|aliment\w*|nutri\w*|dietary|diet|milk|lait|dairy|probiotic\w*|prebiotic\w*|"
        r"argan|olive|olives|date palm|dates|dattes|honey|miel|cactus|opuntia|couscous|bread|cereal\w*|"
        r"wheat|bl[ée]|flour|farine|beverage\w*|boisson\w*|infant formula|vitamin\w*|saffron|safran|"
        r"carob|caroube|camel|quinoa|legume\w*|chickpea\w*|fertili[sz]\w*|engrais|biostimul\w*|"
        r"phosphate fertili\w*|sardine\w*|edible|comestible)\b", re.I),
}
# Faux positifs typiques des titres de brevets
NOT_WATER = re.compile(r"water[- ](soluble|proof|resistant|repellent|based|borne|insoluble|dispersible|"
                       r"free|absorbing|swellable|jet|heater|wind)|aqueous|chauffe-eau|jet d'eau|"
                       r"solar water", re.I)
MA_APPLICANT = re.compile(
    r"maroc|morocc|universit\w* (intern\w*ionale? de rabat|mohamm?ed|hassan|cadi|ibn|sidi|moulay|"
    r"abdelmalek|chouaib|sultan|euro[- ]?m[ée]diterran|privée)|uemf|\bocp\b|mascir|um6p|cnrst|inra\b|iav\b|"
    r"akhawayn|universiapolis|ecole (nationale|mohammadia|hassania)|[ée]cole sup[ée]rieure|esith|"
    r"\bonee\b|\biresen\b|\binrh\b|halieutique|\bmasen\b|lydec|cosumar|lesieur|managem|\bmascir\b", re.I)


def themes_of(title):
    t = title or ""
    out = []
    if THEME_RX["eau"].search(t) and not (NOT_WATER.search(t) and not re.search(
            r"irrigat|desalin|waste|effluent|drinking|potable", t, re.I)):
        out.append("eau")
    if THEME_RX["nutrition"].search(t):
        out.append("nutrition")
    return out


def to_int(v):
    try:
        return int(float(v))
    except (TypeError, ValueError):
        return None


def espacenet(pn):
    return f"https://worldwide.espacenet.com/patent/search?q=pn%3D{pn}"


def main():
    path = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT
    if not path.exists():
        raise SystemExit(f"Fichier introuvable : {path}")
    sheets = read_sheets(path)
    inventors = {r["inventor"]: r for r in sheets["inventors"] if r.get("inventor")}
    rows = [dict(r, _pct=True) for r in sheets["pct_list"]] + \
           [dict(r, _pct=False) for r in sheets["non_pct_inventions"]]
    rows = [r for r in rows if r.get("inventor") and r.get("status") != "possible"]

    # Lien vérifiable avec le Maroc pour chaque inventeur
    linked = defaultdict(list)
    for r in rows:
        if r.get("inventor_residence") == "MA":
            linked[r["inventor"]].append("résidence au Maroc lors d'un dépôt")
        if MA_APPLICANT.search(r.get("first_applicant") or ""):
            linked[r["inventor"]].append(f"déposant marocain ({r['first_applicant']})")

    patents, people, excluded = {}, {}, Counter()
    for r in rows:
        themes = themes_of(r.get("title"))
        if not themes:
            continue
        name = r["inventor"]
        info = inventors.get(name, {})
        lives = info.get("lives_in") or r.get("inventor_residence")
        if lives != "MA" and not linked[name]:
            excluded[name] += 1  # présélection par le nom uniquement : non importé
            continue
        pid = r["pct"] if r["_pct"] else (r.get("representative_publication") or f"FAM{r['family_id']}")
        p = patents.setdefault(pid, {
            "id": pid, "pct": r["_pct"], "title": (r.get("title") or "").strip().capitalize(),
            "year": to_int((r.get("filing_date") or "")[:4]), "applicant": r.get("first_applicant"),
            "applicant_ma": bool(MA_APPLICANT.search(r.get("first_applicant") or "")),
            "url": espacenet(pid), "family_publications": to_int(r.get("family_publications_worldwide")),
            "family_id": r.get("family_id"), "themes": themes, "inventors": [],
        })
        if name not in [i["name"] for i in p["inventors"]]:
            p["inventors"].append({"name": name, "residence": r.get("inventor_residence"),
                                   "status": r.get("status")})
        if name not in people:
            ev = sorted(set(linked[name]))
            people[name] = {
                "name": name, "lives_in": lives,
                "pct_total": to_int(info.get("PCT_complete")),
                "inventions_total": to_int(info.get("worldwide_inventions")),
                "first_year": to_int(info.get("first_year")), "last_year": to_int(info.get("last_year")),
                "main_applicants": info.get("main_applicants"),
                "evidence": "; ".join(ev[:2]) if lives != "MA" else None,
            }
    OUT.write_text(json.dumps({"source": path.name, "patents": list(patents.values()),
                               "inventors": list(people.values())}, ensure_ascii=False))
    n_pct = sum(p["pct"] for p in patents.values())
    abroad = sum(1 for p in people.values() if p["lives_in"] != "MA")
    print(f"✔ {len(patents)} brevets eau/nutrition ({n_pct} PCT, {len(patents) - n_pct} nationaux), "
          f"{len(people)} inventeurs dont {abroad} à l'étranger avec lien vérifiable → "
          f"{OUT.relative_to(ROOT)}")
    print(f"  {len(excluded)} inventeurs à l'étranger écartés (sélectionnés sur le seul nom, sans lien vérifiable)")


if __name__ == "__main__":
    main()
