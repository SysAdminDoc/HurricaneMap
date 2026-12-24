#!/usr/bin/env python3
"""Add the islands a landfall can be on to data/us-states.geojson.

Why this exists. The state outlines the atlas began with are the generalised
ones every choropleth tutorial uses: Puerto Rico is the main island alone, and
the U.S. Virgin Islands are not there at all. A landfall record is given to the
state whose outline it is nearest, so the five records NHC marks in the Virgin
Islands had no outline to be near, and Hugo's 1989 Category 4 landfall on
St. Croix was missing.

Florida's Keys are not added here. Monroe County's outline in
data/coastal-counties.json places those landfalls (see island_polygons in
scripts/preprocess_hurdat2.py).

What it adds, and what it leaves alone. Each state's original polygon stays as
the first polygon of that state, byte for byte, because the map draws it and
every existing landfall was attributed against it. The Census Bureau's
1:5,000,000 cartographic boundary file supplies the rest:

  Puerto Rico      the four rings east of the main island: Vieques, Culebra and
                   two cays off Fajardo
  U.S. Virgin Islands
                   all five rings: St. Croix, St. Thomas, St. John, Hans Lollik
                   and Savana Island

Mona, Desecheo and Caja de Muertos are left out on purpose. Mona sits halfway
to the Dominican Republic, and the half-degree reach of the landfall lookup,
measured from Mona, covers water off Punta Cana.

Culebra is not optional once the Virgin Islands are there. Karen 2019 has a
landfall record at 18.3N 65.3W, on Culebra, which is 35 km from the outline of
the main island and 23 km from St. Thomas.

Source: U.S. Census Bureau cartographic boundary file, public domain, pinned by
the hash below.

Usage:
    py -3.12 scripts/build_state_islands.py           rewrite the file
    py -3.12 scripts/build_state_islands.py --check   fail if it would change
"""

from __future__ import annotations

import hashlib
import json
import struct
import sys
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_PATH = ROOT / "data" / "us-states.geojson"
CACHE = ROOT / "tmp" / "state-islands" / "cb_2025_us_state_5m.zip"

SOURCE_URL = "https://www2.census.gov/geo/tiger/GENZ2025/shp/cb_2025_us_state_5m.zip"
SOURCE_NAME = "U.S. Census Bureau cartographic boundary file, states, 1:5,000,000, 2025"
SOURCE_SHA256 = "8a45692bc532dbd38938a1924f445850cef2682ea67d750d7fd2f19cfe836903"

COORDINATE_DECIMALS = 6

# 2020 Census of the U.S. Virgin Islands, total population:
# https://www.census.gov/newsroom/press-releases/2021/2020-census-us-virgin-islands.html
VIRGIN_ISLANDS_POPULATION_2020 = 87146
SQUARE_METRES_PER_SQUARE_MILE = 2589988.110336

VIRGIN_ISLANDS = {"fips": "78", "name": "U.S. Virgin Islands"}


def east_of_the_main_island(ring):
    return min(lon for lon, _ in ring) > -65.6


def every_ring(_ring):
    return True


# fips: (name in data/us-states.geojson, which Census rings to take, how many
# that has to be). The count is asserted so a new edition of the boundary file
# that draws the islands differently stops the build instead of changing which
# landfalls the atlas holds.
ISLANDS = {
    "72": ("Puerto Rico", east_of_the_main_island, 4),
    "78": ("U.S. Virgin Islands", every_ring, 5),
}

# Points each outline has to get right, checked before anything is written.
PROBES = [
    ("Vieques", -65.44, 18.12, "Puerto Rico"),
    ("Culebra", -65.29, 18.31, "Puerto Rico"),
    ("Christiansted, St. Croix", -64.70, 17.74, "U.S. Virgin Islands"),
    ("Charlotte Amalie, St. Thomas", -64.93, 18.35, "U.S. Virgin Islands"),
    ("Cruz Bay, St. John", -64.78, 18.33, "U.S. Virgin Islands"),
    ("Road Town, Tortola", -64.62, 18.43, None),
    ("Spanish Town, Virgin Gorda", -64.44, 18.45, None),
    ("Mona Island", -67.89, 18.09, None),
    ("Anegada Passage", -64.2, 18.2, None),
]


def fetch_source() -> bytes:
    if CACHE.exists():
        payload = CACHE.read_bytes()
    else:
        request = urllib.request.Request(SOURCE_URL, headers={"User-Agent": "research-client/1.0"})
        with urllib.request.urlopen(request, timeout=60) as response:
            payload = response.read()
    digest = hashlib.sha256(payload).hexdigest()
    if digest != SOURCE_SHA256:
        raise SystemExit(
            f"{SOURCE_URL} hashes to {digest}, not the pinned {SOURCE_SHA256}; "
            "read what changed before repinning"
        )
    if not CACHE.exists():
        CACHE.parent.mkdir(parents=True, exist_ok=True)
        CACHE.write_bytes(payload)
    return payload


def read_dbf(payload: bytes):
    """The attribute table: one dict of strings per record."""
    count, header_length, record_length = struct.unpack("<IHH", payload[4:12])
    fields = []
    offset = 32
    while payload[offset] != 0x0D:
        name = payload[offset:offset + 11].split(b"\0")[0].decode("ascii")
        fields.append((name, payload[offset + 16]))
        offset += 32
    records = []
    for index in range(count):
        row = payload[header_length + index * record_length:header_length + (index + 1) * record_length]
        position = 1
        record = {}
        for name, length in fields:
            record[name] = row[position:position + length].decode("latin-1").strip()
            position += length
        records.append(record)
    return records


def read_shp(payload: bytes):
    """The geometry: one list of rings per record, each ring a list of (lon, lat)."""
    shapes = []
    offset = 100
    while offset < len(payload):
        _, content_words = struct.unpack(">ii", payload[offset:offset + 8])
        offset += 8
        record = payload[offset:offset + content_words * 2]
        offset += content_words * 2
        shape_type = struct.unpack("<i", record[:4])[0]
        if shape_type == 0:
            shapes.append([])
            continue
        if shape_type != 5:
            raise SystemExit(f"expected polygons in the boundary file, found shape type {shape_type}")
        part_count, point_count = struct.unpack("<ii", record[36:44])
        starts = list(struct.unpack(f"<{part_count}i", record[44:44 + 4 * part_count])) + [point_count]
        base = 44 + 4 * part_count
        flat = struct.unpack(f"<{2 * point_count}d", record[base:base + 16 * point_count])
        shapes.append([
            [(flat[2 * i], flat[2 * i + 1]) for i in range(starts[part], starts[part + 1])]
            for part in range(part_count)
        ])
    return shapes


def load_census(payload: bytes):
    """{fips: (land area in square metres, rings)} from the zipped shapefile."""
    with zipfile.ZipFile(__import__("io").BytesIO(payload)) as archive:
        shp_name = next(name for name in archive.namelist() if name.endswith(".shp"))
        records = read_dbf(archive.read(shp_name[:-4] + ".dbf"))
        shapes = read_shp(archive.read(shp_name))
    return {
        record["STATEFP"]: (int(record["ALAND"]), rings)
        for record, rings in zip(records, shapes)
    }


def signed_area(ring) -> float:
    return sum(
        ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1]
        for i in range(len(ring) - 1)
    ) / 2.0


def geojson_ring(ring):
    """Rounded, closed, without repeated points, and counter-clockwise (RFC 7946)."""
    rounded = []
    for lon, lat in ring:
        point = [round(lon, COORDINATE_DECIMALS), round(lat, COORDINATE_DECIMALS)]
        if not rounded or rounded[-1] != point:
            rounded.append(point)
    if rounded[0] != rounded[-1]:
        rounded.append(list(rounded[0]))
    if len(rounded) < 4:
        raise SystemExit("an island ring collapsed to fewer than three points when rounded")
    if signed_area(rounded) < 0:
        rounded.reverse()
    return rounded


def island_polygons(census, fips):
    name, wanted, expected = ISLANDS[fips]
    _, rings = census[fips]
    picked = [ring for ring in rings if wanted(ring)]
    if len(picked) != expected:
        raise SystemExit(
            f"{name}: the boundary file has {len(picked)} island rings where this build expects {expected}"
        )
    # West to east, so the order in the file does not depend on the order in
    # the shapefile.
    picked.sort(key=lambda ring: (min(lon for lon, _ in ring), min(lat for _, lat in ring)))
    return [[geojson_ring(ring)] for ring in picked]


def first_polygon(geometry):
    """The outline a state had before any island was added."""
    if geometry["type"] == "Polygon":
        return geometry["coordinates"]
    return geometry["coordinates"][0]


def serialise(feature) -> str:
    return json.dumps(feature, separators=(",", ":"), ensure_ascii=False)


def point_in_ring(lon, lat, ring) -> bool:
    inside = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, yi = ring[i]
        xj, yj = ring[j]
        if (yi > lat) != (yj > lat) and lon < (xj - xi) * (lat - yi) / ((yj - yi) or 1e-12) + xi:
            inside = not inside
        j = i
    return inside


def state_containing(lon, lat, features):
    for feature in features:
        geometry = feature["geometry"]
        polygons = [geometry["coordinates"]] if geometry["type"] == "Polygon" else geometry["coordinates"]
        for polygon in polygons:
            if point_in_ring(lon, lat, polygon[0]):
                return feature["properties"]["name"]
    return None


def build() -> str:
    census = load_census(fetch_source())
    lines = OUT_PATH.read_text(encoding="utf-8").split("\n")
    if lines[0] != '{"type":"FeatureCollection","features":[' or lines[-1] != "]}":
        raise SystemExit("data/us-states.geojson is no longer one feature per line; this build edits it line by line")

    # Each line is kept exactly as it is unless this build changes that state,
    # so a state it does not touch cannot move by a byte.
    raw = {}
    features = []
    for line in lines[1:-1]:
        feature = json.loads(line.rstrip(","))
        if feature["id"] == VIRGIN_ISLANDS["fips"]:
            continue
        raw[feature["id"]] = line.rstrip(",")
        features.append(feature)

    by_fips = {feature["id"]: feature for feature in features}
    fips = "72"
    name = ISLANDS[fips][0]
    feature = by_fips[fips]
    if feature["properties"]["name"] != name:
        raise SystemExit(f"feature {fips} is {feature['properties']['name']!r}, not {name!r}")
    feature["geometry"] = {
        "type": "MultiPolygon",
        "coordinates": [first_polygon(feature["geometry"])] + island_polygons(census, fips),
    }
    raw[fips] = serialise(feature)

    land_square_metres, _ = census[VIRGIN_ISLANDS["fips"]]
    density = VIRGIN_ISLANDS_POPULATION_2020 / (land_square_metres / SQUARE_METRES_PER_SQUARE_MILE)
    features.append({
        "type": "Feature",
        "id": VIRGIN_ISLANDS["fips"],
        "properties": {"name": VIRGIN_ISLANDS["name"], "density": round(density, 1)},
        "geometry": {"type": "MultiPolygon", "coordinates": island_polygons(census, VIRGIN_ISLANDS["fips"])},
    })

    for label, lon, lat, expected in PROBES:
        found = state_containing(lon, lat, features)
        if found != expected:
            raise SystemExit(f"{label} ({lat}N {-lon}W) reads as {found!r}; it should be {expected!r}")

    body = ",\n".join(raw.get(feature["id"]) or serialise(feature) for feature in features)
    return '{"type":"FeatureCollection","features":[\n' + body + "\n]}"


def main() -> int:
    text = build()
    current = OUT_PATH.read_text(encoding="utf-8")
    if "--check" in sys.argv[1:]:
        if text != current:
            print("data/us-states.geojson is not what scripts/build_state_islands.py writes", file=sys.stderr)
            return 1
        print(f"state islands ok ({SOURCE_NAME})")
        return 0
    if text == current:
        print("data/us-states.geojson already carries the islands")
        return 0
    OUT_PATH.write_bytes(text.encode("utf-8"))
    print(f"wrote {OUT_PATH.relative_to(ROOT).as_posix()} ({len(text.encode('utf-8'))} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
