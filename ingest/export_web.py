"""Prépare les données lues par l'interface web (static/data/).

  - atlas.db.gz  copie compressée de data/platform.db, sans la table des auto-déclarations
  - config.json  thèmes, mots-clés, secteurs et mots vides utilisés par static/api.js

Lancé automatiquement à la fin de build_db.py. Usage manuel : python3 ingest/export_web.py
"""
import gzip
import json
import shutil
import sqlite3
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from config import COUNTRY, SECTORS, STOPWORDS, THEMES  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
DB = ROOT / "data" / "platform.db"
OUT = ROOT / "static" / "data"
OTHER = "Autre / transversal"


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        copy = Path(tmp) / "atlas.db"
        shutil.copy(DB, copy)
        con = sqlite3.connect(copy)
        # Les auto-déclarations contiennent des e-mails : elles ne quittent jamais le poste
        con.execute("DROP TABLE IF EXISTS declarations")
        con.commit()
        con.execute("VACUUM")
        con.close()
        with open(copy, "rb") as src, gzip.open(OUT / "atlas.db.gz", "wb", compresslevel=9) as dst:
            shutil.copyfileobj(src, dst)
    config = {
        "country": COUNTRY, "sectors": SECTORS, "other": OTHER, "stopwords": STOPWORDS,
        "themes": {k: {"label": v["label"], "subthemes": v["subthemes"]} for k, v in THEMES.items()},
    }
    (OUT / "config.json").write_text(json.dumps(config, ensure_ascii=False), encoding="utf-8")
    size = (OUT / "atlas.db.gz").stat().st_size / 1e6
    print(f"✔ static/data : atlas.db.gz ({size:.1f} Mo), config.json")


if __name__ == "__main__":
    main()
