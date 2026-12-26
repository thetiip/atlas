#!/usr/bin/env bash
# Lance la plateforme. Options :
#   ./run.sh            construit la base si besoin puis démarre le serveur
#   ./run.sh --refresh  recollecte OpenAlex + CORDIS puis reconstruit la base
set -euo pipefail
cd "$(dirname "$0")"
PORT="${PORT:-8000}"

if [[ "${1:-}" == "--refresh" ]]; then
  python3 ingest/openalex.py
  [[ -f data/cordis/he.zip ]] || python3 ingest/cordis.py --download
  python3 ingest/cordis.py
  [[ -f maroc_inventors_PCT_complete.xlsx ]] && python3 ingest/patents.py
  python3 ingest/build_db.py
elif [[ ! -f data/platform.db ]]; then
  [[ -f data/openalex_snapshot.json ]] || python3 ingest/openalex.py
  [[ -f data/patents_snapshot.json || ! -f maroc_inventors_PCT_complete.xlsx ]] || python3 ingest/patents.py
  python3 ingest/build_db.py
fi
[[ -f static/data/atlas.db.gz ]] || python3 ingest/export_web.py

python3 server.py "$PORT"
