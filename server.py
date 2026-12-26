"""Serveur local de la plateforme. Aucune dépendance externe.

Le site est entièrement statique (dossier static/) : les données sont interrogées dans le
navigateur (static/api.js). Ce serveur sert seulement les fichiers, avec des en-têtes de sécurité.
Le même dossier est publié tel quel sur GitHub Pages.

    python3 server.py            # http://localhost:8000
    python3 server.py 8080       # autre port
"""
import os
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"
DATA = STATIC / "data" / "atlas.db.gz"


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".wasm": "application/wasm",
                      ".gz": "application/gzip", ".js": "text/javascript"}

    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(STATIC), **kw)

    CSP = ("default-src 'self'; "
           "script-src 'self' 'wasm-unsafe-eval' https://cdnjs.cloudflare.com https://unpkg.com; "
           "style-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com https://fonts.googleapis.com; "
           "font-src https://fonts.gstatic.com; "
           "img-src 'self' data: https://server.arcgisonline.com https://cdnjs.cloudflare.com; "
           "connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'; object-src 'none'")

    def end_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "SAMEORIGIN")
        self.send_header("Referrer-Policy", "same-origin")
        self.send_header("Content-Security-Policy", self.CSP)
        # Le navigateur revalide à chaque chargement : jamais de vieille version de l'interface
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def list_directory(self, path):
        self.send_error(404)

    def log_message(self, fmt, *args):
        msg = fmt % args
        if " 4" in msg or " 5" in msg:
            sys.stderr.write(msg + "\n")


if __name__ == "__main__":
    if not DATA.exists():
        raise SystemExit("Données absentes : lancez `python3 ingest/build_db.py` d'abord.")
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    # 127.0.0.1 : accessible seulement depuis cette machine. HOST=0.0.0.0 pour l'ouvrir au réseau.
    host = os.environ.get("HOST", "127.0.0.1")
    print(f"Plateforme disponible sur http://localhost:{port} (écoute sur {host}:{port})")
    ThreadingHTTPServer((host, port), Handler).serve_forever()
