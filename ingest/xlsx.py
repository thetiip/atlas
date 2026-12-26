"""Lecteur .xlsx minimal (bibliothèque standard uniquement : zipfile + XML)."""
import re
import zipfile
from xml.etree import ElementTree as ET

M = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
R = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"


def _col(ref):
    n = 0
    for c in re.match(r"[A-Z]+", ref).group():
        n = n * 26 + ord(c) - 64
    return n - 1


def read_sheets(path):
    """Retourne {nom_feuille: [dict(entête -> valeur), ...]} (1re ligne = entêtes)."""
    z = zipfile.ZipFile(path)
    shared = []
    if "xl/sharedStrings.xml" in z.namelist():
        root = ET.fromstring(z.read("xl/sharedStrings.xml"))
        shared = ["".join(t.text or "" for t in si.iter(M + "t")) for si in root.findall(M + "si")]
    rels = ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))
    target = {r.get("Id"): r.get("Target") for r in rels}
    sheets = {}
    for s in ET.fromstring(z.read("xl/workbook.xml")).find(M + "sheets"):
        t = target[s.get(R + "id")].lstrip("/")
        part = t if t.startswith("xl/") else "xl/" + t
        rows = []
        for row in ET.fromstring(z.read(part)).iter(M + "row"):
            vals = {}
            for c in row.findall(M + "c"):
                typ, v = c.get("t"), c.find(M + "v")
                if typ == "inlineStr":
                    val = "".join(x.text or "" for x in c.iter(M + "t"))
                elif v is None:
                    val = None
                elif typ == "s":
                    val = shared[int(v.text)]
                else:
                    val = v.text
                vals[_col(c.get("r"))] = val
            rows.append([vals.get(j) for j in range(max(vals) + 1)] if vals else [])
        header = [h or f"col{i}" for i, h in enumerate(rows[0])] if rows else []
        sheets[s.get("name")] = [
            {h: (r[i] if i < len(r) and r[i] not in ("", "null") else None) for i, h in enumerate(header)}
            for r in rows[1:] if r]
    return sheets
