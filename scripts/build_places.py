#!/usr/bin/env python3
"""Build data/places.json, the ZIP code and town list nearby search looks up.

Every U.S. ZIP Code Tabulation Area and Census place (cities, towns, villages
and census-designated places) with its internal point, from the Census
Bureau's 2025 Gazetteer files. Coordinates are kept to hundredths of a degree
(about half a mile), which is closer than a nearby search needs.

The app searches this file on the device. Nothing typed into the search box
leaves the browser.

Usage: py -3.12 scripts/build_places.py [download-folder]
The two zip files are downloaded into the folder when they aren't there yet.
"""

import csv
import io
import json
import re
import sys
import tempfile
import unicodedata
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "places.json"
BASE = "https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2025_Gazetteer/"
ZCTA = "2025_Gaz_zcta_national.zip"
PLACE = "2025_Gaz_place_national.zip"
PAGE = "https://www.census.gov/geographies/reference-files/time-series/geo/gazetteer-files.html"

# The Gazetteer writes the legal description after the name ("Miami city"),
# and "(balance)" after a city that shares its government with a county.
BALANCE = re.compile(r"\s*\(balance\)$")
DESCRIPTOR = re.compile(
    r"\s+(?:city and borough|consolidated government|metropolitan government|"
    r"metro government|unified government|consolidated city|urban county|"
    r"municipality|comunidad|zona urbana|corporation|plantation|borough|village|city|town|CDP)$"
)


def rows(archive):
    with zipfile.ZipFile(archive) as bundle:
        name = next(item for item in bundle.namelist() if item.endswith(".txt"))
        text = bundle.read(name).decode("utf-8-sig")
    reader = csv.reader(io.StringIO(text), delimiter="|")
    header = [column.strip() for column in next(reader)]
    for row in reader:
        yield dict(zip(header, (value.strip() for value in row)))


def fetch(folder, name):
    path = folder / name
    if not path.exists():
        request = urllib.request.Request(BASE + name, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(request, timeout=120) as response:
            path.write_bytes(response.read())
    return path


def hundredths(value):
    return round(float(value) * 100)


def main():
    folder = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(tempfile.gettempdir()) / "hurricanemap-gazetteer"
    folder.mkdir(parents=True, exist_ok=True)

    zips = []
    for row in rows(fetch(folder, ZCTA)):
        zips.extend([int(row["GEOID"]), hundredths(row["INTPTLAT"]), hundredths(row["INTPTLONG"])])

    states = []
    places = []
    seen = set()
    for row in sorted(rows(fetch(folder, PLACE)), key=lambda item: (item["USPS"], item["NAME"])):
        name = DESCRIPTOR.sub("", BALANCE.sub("", row["NAME"])).strip()
        key = (unicodedata.normalize("NFC", name).lower(), row["USPS"])
        if not name or key in seen:
            continue
        seen.add(key)
        if row["USPS"] not in states:
            states.append(row["USPS"])
        places.append([name, states.index(row["USPS"]), hundredths(row["INTPTLAT"]), hundredths(row["INTPTLONG"])])

    payload = {
        "schema_version": 1,
        "source": {
            "name": "U.S. Census Bureau 2025 Gazetteer Files (ZCTAs and places)",
            "url": PAGE,
            "files": [BASE + ZCTA, BASE + PLACE],
        },
        "coordinate_scale": 100,
        "zip_count": len(zips) // 3,
        "place_count": len(places),
        "states": states,
        "zips": zips,
        "places": places,
    }
    OUT.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"places ok ({payload['zip_count']} ZIP codes, {payload['place_count']} places, {OUT.stat().st_size / 1024:.0f} KB)")


if __name__ == "__main__":
    main()
