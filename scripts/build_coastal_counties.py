#!/usr/bin/env python3
"""Build data/coastal-counties.json, the counties the county pages can cover.

Every county and county-equivalent in the Census Bureau's 2024 cartographic
boundary file (1:500,000) is listed with its 2020 center of population: the 50
states, DC, Puerto Rico's 78 municipios and the three U.S. Virgin Islands
districts. The Pacific island areas are left out, because no Atlantic or East
Pacific track reaches them. The page build gives a county a page when a storm
came ashore in it or passed near its center (scripts/county-pages.mjs), so the
file does not decide that.

The Census Bureau publishes no 2020 center of population for the Virgin
Islands, so their districts use the center of their outline instead, marked
"center": "geographic", with no population.

The county pages place a landfall in the county whose boundary holds it, and
measure passes from the population center, which keeps Monroe County's point
in the Keys instead of the Everglades. Boundaries, simplified to about 1,000
feet, are kept only for counties within RING_REACH_KM of a landfall in their
state; no other county can be given one, and an inland outline would only add
weight. After a HURDAT2 refresh adds a landfall somewhere new, run this again:
the page build stops if a landfall finds no county.

The 1:500,000 file leaves out the Dry Tortugas, which belong to Monroe County
and where HURDAT2 marks four landfalls (1870, 1919, 1944 and Ian in 2022).
Their outline comes from the Dry Tortugas National Park polygon in the
Census Bureau's TIGER/Line area landmarks for Florida.

Usage: py -3.12 scripts/build_coastal_counties.py [download-folder]
"""

import csv
import io
import json
import math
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
CENTERS = "https://www2.census.gov/geo/docs/reference/cenpop2020/county/CenPop2020_Mean_CO.txt"
CENTER_PAGE = "https://www.census.gov/geographies/reference-files/time-series/geo/centers-population.html"
LANDMARKS = "https://www2.census.gov/geo/tiger/TIGER2024/AREALM/tl_2024_{fips}_arealm.zip"
LANDMARK_PAGE = "https://www.census.gov/geographies/mapping-files/time-series/geo/tiger-line-file.html"
# Islands a county owns that the 1:500,000 file drops, by county GEOID. The park
# boundary is mostly water around the island group, so it is kept apart as
# landfall_rings: it places NHC's own landfall records and nothing else.
EXTRA_ISLANDS = {"12087": "Dry Tortugas Natl Pk"}
TOLERANCE = 0.003  # degrees, about 1,000 feet
SCALE = 1000
LANDFALLS = ROOT / "data" / "landfalls.json"
# American Samoa, Guam and the Northern Mariana Islands.
LEFT_OUT = {"60", "66", "69"}
# landfalls.json names the Virgin Islands this way.
STATE_NAMES = {"United States Virgin Islands": "U.S. Virgin Islands"}
# Wider than the 30 km the page build snaps a landfall to the nearest county.
RING_REACH_KM = 50
KM_PER_DEGREE = 111.32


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


def near_landfall(rings, landfalls):
    """Whether any landfall lies within RING_REACH_KM of these rings (planar, like the page build)."""
    for ring in rings:
        points = [(ring[i] / SCALE, ring[i + 1] / SCALE) for i in range(0, len(ring), 2)]
        lats, lons = [point[0] for point in points], [point[1] for point in points]
        for lat, lon in landfalls:
            scale_x = math.cos(math.radians(lat))
            reach = RING_REACH_KM / KM_PER_DEGREE
            if not (min(lats) - reach <= lat <= max(lats) + reach and min(lons) - reach / scale_x <= lon <= max(lons) + reach / scale_x):
                continue
            for (ay, ax), (by, bx) in zip(points, points[1:] + points[:1]):
                ax, bx = (ax - lon) * scale_x, (bx - lon) * scale_x
                ay, by = ay - lat, by - lat
                dx, dy = bx - ax, by - ay
                along = max(0.0, min(1.0, -(ax * dx + ay * dy) / (dx * dx + dy * dy))) if dx or dy else 0.0
                if math.hypot(ax + along * dx, ay + along * dy) * KM_PER_DEGREE <= RING_REACH_KM:
                    return True
    return False


def outline_center(rings):
    """Area-weighted center of the outline, for districts with no population center."""
    area = cx = cy = 0.0
    for ring in rings:
        for (ay, ax), (by, bx) in zip(ring, ring[1:] + ring[:1]):
            cross = ax * by - bx * ay
            area += cross
            cx += (ax + bx) * cross
            cy += (ay + by) * cross
    return cy / (3 * area), cx / (3 * area)


def main():
    folder = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(tempfile.gettempdir()) / "hurricanemap-counties"
    folder.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(fetch(folder, BOUNDARIES)) as bundle:
        records = list(dbf_records(bundle.read("cb_2024_us_county_500k.dbf")))
        shapes = list(shp_polygons(bundle.read("cb_2024_us_county_500k.shp")))
    text = fetch(folder, CENTERS).read_text(encoding="utf-8-sig")
    centers = {row["STATEFP"] + row["COUNTYFP"]: row for row in csv.DictReader(io.StringIO(text))}
    landfalls_by_state = {}
    for landfall in json.loads(LANDFALLS.read_text(encoding="utf-8")):
        landfalls_by_state.setdefault(landfall["state"], []).append((landfall["lat"], landfall["lon"]))

    counties = []
    for index in sorted(range(len(records)), key=lambda i: records[i]["GEOID"]):
        record = records[index]
        fips = record["STATEFP"]
        if fips in LEFT_OUT:
            continue
        state_name = STATE_NAMES.get(record["STATE_NAME"], record["STATE_NAME"])
        rings = []
        for ring in shapes[index]:
            simple = simplify(ring, TOLERANCE)
            if len(simple) >= 4:
                rings.append([round(value * SCALE) for point in simple for value in point])
        landfall_rings = []
        extra = EXTRA_ISLANDS.get(record["GEOID"])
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
        center = centers.get(record["GEOID"])
        if center:
            lat, lon = float(center["LATITUDE"]), float(center["LONGITUDE"])
            population, kind = int(center["POPULATION"]), "population"
        else:
            lat, lon = outline_center(shapes[index])
            population, kind = None, "geographic"
        near = landfall_rings or near_landfall(rings, landfalls_by_state.get(state_name, []))
        counties.append({
            "geoid": record["GEOID"],
            "name": f"{record['NAMELSAD']}, {record['STUSPS']}",
            "state": state_name,
            "lat": round(lat, 4),
            "lon": round(lon, 4),
            "center": kind,
            "population_2020": population,
            "rings": rings if near else [],
            "landfall_rings": landfall_rings,
        })

    payload = {
        "schema_version": 1,
        "sources": [
            {"name": "U.S. Census Bureau 2024 cartographic boundary file, counties, 1:500,000", "url": BOUNDARY_PAGE, "file": BOUNDARIES},
            {"name": "U.S. Census Bureau 2020 centers of population by county", "url": CENTER_PAGE, "file": CENTERS},
            {"name": "U.S. Census Bureau 2024 TIGER/Line area landmarks (Dry Tortugas National Park, Monroe County)", "url": LANDMARK_PAGE},
        ],
        "coordinate_scale": SCALE,
        "simplify_tolerance_deg": TOLERANCE,
        "counties": counties,
    }
    OUT.write_text(json.dumps(payload, separators=(",", ":")) + "\n", encoding="utf-8")
    points = sum(len(ring) // 2 for county in counties for ring in county["rings"])
    outlined = sum(1 for county in counties if county["rings"])
    print(f"counties ok ({len(counties)} counties, {outlined} with outlines, {points} boundary points, {OUT.stat().st_size / 1024:.0f} KB)")


if __name__ == "__main__":
    main()
