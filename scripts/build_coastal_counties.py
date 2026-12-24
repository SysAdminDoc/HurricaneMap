#!/usr/bin/env python3
"""Build data/coastal-counties.json, the counties the county pages cover.

Each coastal county gets its boundary from the Census Bureau's 2024
cartographic boundary file (1:500,000), simplified to about 1,000 feet, and
its 2020 center of population. The county pages place a landfall in the
county whose boundary holds it, and measure passes from the population center,
which keeps Monroe County's point in the Keys instead of the Everglades.

Florida is the first state. Its 35 coastal counties are the ones that touch
the Gulf or the Atlantic.

The 1:500,000 file leaves out the Dry Tortugas, which belong to Monroe County
and where HURDAT2 marks four landfalls (1870, 1919, 1944 and Ian in 2022).
Their outline comes from the Dry Tortugas National Park polygon in the
Census Bureau's TIGER/Line area landmarks for Florida.

Usage: py -3.12 scripts/build_coastal_counties.py [download-folder]
"""

import csv
import io
import json
import struct
import sys
import tempfile
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "coastal-counties.json"
BOUNDARIES = "https://www2.census.gov/geo/tiger/GENZ2024/shp/cb_2024_us_county_500k.zip"
BOUNDARY_PAGE = "https://www.census.gov/geographies/mapping-files/time-series/geo/carto-boundary-file.html"
CENTERS = "https://www2.census.gov/geo/docs/reference/cenpop2020/county/CenPop2020_Mean_CO{fips}.txt"
CENTER_PAGE = "https://www.census.gov/geographies/reference-files/time-series/geo/centers-population.html"
LANDMARKS = "https://www2.census.gov/geo/tiger/TIGER2024/AREALM/tl_2024_{fips}_arealm.zip"
LANDMARK_PAGE = "https://www.census.gov/geographies/mapping-files/time-series/geo/tiger-line-file.html"
# Islands a county owns that the 1:500,000 file drops, by county GEOID. The park
# boundary is mostly water around the island group, so it is kept apart as
# landfall_rings: it places NHC's own landfall records and nothing else.
EXTRA_ISLANDS = {"12087": "Dry Tortugas Natl Pk"}
TOLERANCE = 0.003  # degrees, about 1,000 feet
SCALE = 1000

STATES = {
    "12": ("FL", "Florida", [
        "Escambia", "Santa Rosa", "Okaloosa", "Walton", "Bay", "Gulf", "Franklin", "Wakulla", "Jefferson",
        "Taylor", "Dixie", "Levy", "Citrus", "Hernando", "Pasco", "Pinellas", "Hillsborough", "Manatee",
        "Sarasota", "Charlotte", "Lee", "Collier", "Monroe", "Miami-Dade", "Broward", "Palm Beach", "Martin",
        "St. Lucie", "Indian River", "Brevard", "Volusia", "Flagler", "St. Johns", "Duval", "Nassau",
    ]),
}


def fetch(folder, url):
    path = folder / url.rsplit("/", 1)[1]
    if not path.exists():
        request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(request, timeout=300) as response:
            path.write_bytes(response.read())
    return path


def dbf_records(data):
    count, header_length, record_length = struct.unpack("<IHH", data[4:12])
    fields, offset = [], 32
    while data[offset] != 0x0D:
        name = data[offset:offset + 11].split(b"\0", 1)[0].decode("ascii")
        fields.append((name, data[offset + 16]))
        offset += 32
    for index in range(count):
        start = header_length + index * record_length + 1
        record, position = {}, start
        for name, length in fields:
            record[name] = data[position:position + length].decode("utf-8").strip()
            position += length
        yield record


def shp_polygons(data):
    offset = 100
    while offset < len(data):
        length = struct.unpack(">I", data[offset + 4:offset + 8])[0] * 2
        content = data[offset + 8:offset + 8 + length]
        offset += 8 + length
        if struct.unpack("<i", content[:4])[0] != 5:
            yield []
            continue
        parts, points = struct.unpack("<ii", content[36:44])
        starts = list(struct.unpack(f"<{parts}i", content[44:44 + 4 * parts])) + [points]
        base = 44 + 4 * parts
        coords = struct.unpack(f"<{points * 2}d", content[base:base + 16 * points])
        yield [[(coords[2 * i + 1], coords[2 * i]) for i in range(starts[p], starts[p + 1])] for p in range(parts)]


def simplify(points, tolerance):
    """Douglas-Peucker on (lat, lon) pairs."""
    if len(points) < 3:
        return points
    keep = [False] * len(points)
    keep[0] = keep[-1] = True
    stack = [(0, len(points) - 1)]
    while stack:
        first, last = stack.pop()
        (ay, ax), (by, bx) = points[first], points[last]
        dx, dy = bx - ax, by - ay
        norm = (dx * dx + dy * dy) ** 0.5
        worst, index = 0.0, None
        for i in range(first + 1, last):
            py, px = points[i]
            distance = abs(dy * px - dx * py + bx * ay - by * ax) / norm if norm else ((px - ax) ** 2 + (py - ay) ** 2) ** 0.5
            if distance > worst:
                worst, index = distance, i
        if index is not None and worst > tolerance:
            keep[index] = True
            stack.extend([(first, index), (index, last)])
    return [point for point, kept in zip(points, keep) if kept]


def main():
    folder = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(tempfile.gettempdir()) / "hurricanemap-counties"
    folder.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(fetch(folder, BOUNDARIES)) as bundle:
        records = list(dbf_records(bundle.read("cb_2024_us_county_500k.dbf")))
        shapes = list(shp_polygons(bundle.read("cb_2024_us_county_500k.shp")))

    counties = []
    for fips, (code, state_name, names) in STATES.items():
        text = fetch(folder, CENTERS.format(fips=fips)).read_text(encoding="utf-8-sig")
        centers = {row["COUNAME"]: row for row in csv.DictReader(io.StringIO(text))}
        for name in names:
            index = next(i for i, record in enumerate(records) if record["STATEFP"] == fips and record["NAME"] == name)
            rings = []
            for ring in shapes[index]:
                simple = simplify(ring, TOLERANCE)
                if len(simple) >= 4:
                    rings.append([round(value * SCALE) for point in simple for value in point])
            landfall_rings = []
            extra = EXTRA_ISLANDS.get(records[index]["GEOID"])
            if extra:
                with zipfile.ZipFile(fetch(folder, LANDMARKS.format(fips=fips))) as bundle:
                    base = f"tl_2024_{fips}_arealm"
                    marks = list(dbf_records(bundle.read(f"{base}.dbf")))
                    shapes_lm = list(shp_polygons(bundle.read(f"{base}.shp")))
                found = [shapes_lm[i] for i, mark in enumerate(marks) if mark["FULLNAME"] == extra]
                if not found:
                    raise SystemExit(f"{extra} is not in the TIGER/Line area landmarks")
                for ring in found[0]:
                    simple = simplify(ring, TOLERANCE)
                    if len(simple) >= 4:
                        landfall_rings.append([round(value * SCALE) for point in simple for value in point])
            center = centers[name]
            counties.append({
                "geoid": records[index]["GEOID"],
                "name": f"{records[index]['NAMELSAD']}, {code}",
                "state": state_name,
                "lat": round(float(center["LATITUDE"]), 4),
                "lon": round(float(center["LONGITUDE"]), 4),
                "population_2020": int(center["POPULATION"]),
                "rings": rings,
                "landfall_rings": landfall_rings,
            })

    payload = {
        "schema_version": 1,
        "sources": [
            {"name": "U.S. Census Bureau 2024 cartographic boundary file, counties, 1:500,000", "url": BOUNDARY_PAGE, "file": BOUNDARIES},
            {"name": "U.S. Census Bureau 2020 centers of population by county", "url": CENTER_PAGE},
            {"name": "U.S. Census Bureau 2024 TIGER/Line area landmarks (Dry Tortugas National Park, Monroe County)", "url": LANDMARK_PAGE},
        ],
        "coordinate_scale": SCALE,
        "simplify_tolerance_deg": TOLERANCE,
        "counties": counties,
    }
    OUT.write_text(json.dumps(payload, separators=(",", ":")) + "\n", encoding="utf-8")
    points = sum(len(ring) // 2 for county in counties for ring in county["rings"])
    print(f"coastal counties ok ({len(counties)} counties, {points} boundary points, {OUT.stat().st_size / 1024:.0f} KB)")


if __name__ == "__main__":
    main()
