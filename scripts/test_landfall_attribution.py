"""Which marked landfalls the atlas gives to the United States, record by record.

Two things are checked for every record named here: what the lookup says about
the position HURDAT2 states, and what data/landfalls.json holds. The first
catches a change to the lookup; the second catches a data file that was not
rebuilt after one.
"""

import json
from pathlib import Path

from preprocess_hurdat2 import (
    ATL_FILE,
    load_foreign_islands,
    load_land_mask,
    load_states,
    outline_landfalls,
    parse_hurdat2,
    rounding_reach_km,
    state_at_point,
    us_landfall_state,
)

ROOT = Path(__file__).resolve().parent.parent

# The fifteen landfall records NHC marks in the Florida Keys and the Dry
# Tortugas. None is nearer than 63 km to the mainland outline of Florida.
FLORIDA_KEYS = [
    ("AL071865", "1865-10-23T10:00:00Z"),
    ("AL091870", "1870-10-20T14:00:00Z"),
    ("AL041894", "1894-09-25T11:00:00Z"),
    ("AL021897", "1897-09-10T18:00:00Z"),
    ("AL021919", "1919-09-10T07:00:00Z"),
    ("AL021928", "1928-08-13T03:00:00Z"),
    ("AL131944", "1944-10-18T21:00:00Z"),
    ("AL081948", "1948-09-21T17:00:00Z"),
    ("AL091966", "1966-10-05T02:00:00Z"),
    ("AL121994", "1994-11-15T13:00:00Z"),
    ("AL071998", "1998-09-25T15:30:00Z"),
    ("AL131999", "1999-10-15T13:00:00Z"),
    ("AL062008", "2008-08-18T20:30:00Z"),
    ("AL112017", "2017-09-10T13:00:00Z"),
    ("AL092022", "2022-09-28T02:00:00Z"),
]

VIRGIN_ISLANDS = [
    ("AL111989", "1989-09-18T06:00:00Z"),  # Hugo, St. Croix
    ("AL092011", "2011-08-21T23:00:00Z"),  # Irene, St. Croix
    ("AL052019", "2019-08-28T15:30:00Z"),  # Dorian, St. Croix
    ("AL052019", "2019-08-28T18:00:00Z"),  # Dorian, St. Thomas
    ("AL052024", "2024-08-13T23:30:00Z"),  # Ernesto, St. John
]

PUERTO_RICO = [
    ("AL122019", "2019-09-24T23:00:00Z"),  # Karen, on Culebra, 23 km from St. Thomas
]

# Marked landfalls beside the U.S. Virgin Islands that are not on them.
NOT_UNITED_STATES = [
    ("AL141999", "1999-10-21T11:05:00Z"),  # Jose, Tortola
    ("AL072000", "2000-08-22T15:00:00Z"),  # Debby, Virgin Gorda
    ("AL112017", "2017-09-06T16:30:00Z"),  # Irma, Virgin Gorda
    # Lenny: 32 km south of St. Croix. NHC revised its report on 13 May 2026
    # "to remove erroneous St. Croix landfall"; the record still carries the L.
    ("AL161999", "1999-11-17T18:00:00Z"),
]

states = load_states(landfall_records=True)
_, land_and_islands = load_land_mask()
foreign_islands = load_foreign_islands(land_and_islands)

records = {}
wanted = {key for group in (FLORIDA_KEYS, VIRGIN_ISLANDS, PUERTO_RICO, NOT_UNITED_STATES) for key in group}
for storm in parse_hurdat2(ATL_FILE, "AL"):
    for rec in storm["track"]:
        if (storm["id"], rec["t"]) in wanted:
            records[(storm["id"], rec["t"])] = rec

missing = sorted(wanted - set(records))
assert not missing, f"HURDAT2 no longer has a record at {missing}; reread the list in this test"
for key, rec in records.items():
    assert rec["rec"] == "L", f"{key}: HURDAT2 does not mark this record as a landfall"


def attributed(key):
    return us_landfall_state(records[key], states, foreign_islands)


for key in FLORIDA_KEYS:
    assert attributed(key) == "Florida", f"{key}: a Keys landfall reads as {attributed(key)!r}"
for key in VIRGIN_ISLANDS:
    assert attributed(key) == "U.S. Virgin Islands", f"{key}: reads as {attributed(key)!r}"
for key in PUERTO_RICO:
    assert attributed(key) == "Puerto Rico", f"{key}: reads as {attributed(key)!r}"
for key in NOT_UNITED_STATES:
    assert attributed(key) is None, f"{key}: a landfall outside the United States reads as {attributed(key)!r}"

# The reach on an island territory is the rounding of the position and no more.
assert 7.5 < rounding_reach_km(18.3) < 7.8, rounding_reach_km(18.3)
assert rounding_reach_km(0.0) > rounding_reach_km(45.0)

# The British islands a record can be nearer than any American one. Each of
# these is within reach of St. John or of Culebra.
assert {island["name"] for island in foreign_islands} >= {"Tortola", "Virgin Gorda", "Jost Van Dyke"}
for island in foreign_islands:
    for lon, lat in island["ring"]:
        assert state_at_point(lon, lat, states) is None, f"{island['name']} overlaps a state outline"
for label, lon, lat in (
    ("Road Town, Tortola", -64.62, 18.43),
    ("the west end of Tortola", -64.7, 18.4),
    ("Jost Van Dyke", -64.75, 18.45),
):
    found = us_landfall_state({"lon": lon, "lat": lat, "rec": "L"}, states, foreign_islands)
    assert found is None, f"{label} reads as {found!r}"

# A landfall on a barrier island the state outlines leave out is still that
# state's. An earlier rule called every such island foreign.
for label, lon, lat, state in (
    ("Padre Island", -97.3, 26.8, "Texas"),
    ("Ocracoke", -75.9, 35.1, "North Carolina"),
    ("Nantucket", -70.1, 41.3, "Massachusetts"),
):
    found = us_landfall_state({"lon": lon, "lat": lat, "rec": "L"}, states, foreign_islands)
    assert found == state, f"{label} reads as {found!r}"

# One step of a track can come ashore in two territories. Two squares with
# water between them are two landfalls; two that share an edge are one, because
# walking from one state into the next is not coming ashore.
def squares(*spans):
    def state_of(lon, lat):
        if not 0 <= lat <= 1:
            return None
        return next((name for name, west, east in spans if west <= lon <= east), None)
    return state_of


wet, dry = {"lon": 0.0, "lat": 0.5}, {"lon": 10.0, "lat": 0.5}
apart = outline_landfalls(wet, dry, squares(("first", 2, 3), ("second", 6, 11)))
assert [state for *_, state in apart] == ["first", "second"], apart
assert abs(apart[0][1] - 2.0) < 1e-4 and abs(apart[1][1] - 6.0) < 1e-4, apart
touching = outline_landfalls(wet, dry, squares(("first", 2, 6), ("second", 6.0000001, 11)))
assert [state for *_, state in touching] == ["first"], touching
twice = outline_landfalls(wet, dry, squares(("first", 2, 3), ("first", 6, 11)))
assert [state for *_, state in twice] == ["first"], twice

# The data files, which are what the app and the pages read.
landfalls = json.loads((ROOT / "data/landfalls.json").read_text(encoding="utf-8"))
held = {(row["storm_id"], row["t"]): row for row in landfalls}

for key in FLORIDA_KEYS:
    row = held.get(key)
    assert row, f"{key}: missing from data/landfalls.json"
    assert row["state"] == "Florida" and row["inferred"] is False, f"{key}: {row['state']}, inferred {row['inferred']}"
for key in VIRGIN_ISLANDS:
    row = held.get(key)
    assert row, f"{key}: missing from data/landfalls.json"
    assert row["state"] == "U.S. Virgin Islands" and row["inferred"] is False, f"{key}: {row['state']}"
for key in PUERTO_RICO:
    assert held[key]["state"] == "Puerto Rico", f"{key}: {held[key]['state']}"
for key in NOT_UNITED_STATES:
    assert key not in held, f"{key}: in data/landfalls.json as {held[key]['state']}"

irma = sorted((row for row in landfalls if row["storm_id"] == "AL112017"), key=lambda row: row["t"])
assert [row["t"] for row in irma] == ["2017-09-10T13:00:00Z", "2017-09-10T19:30:00Z"], [row["t"] for row in irma]
assert irma[0]["wind"] == 115 and irma[0]["category"] == 4, irma[0]

# The 1867 hurricane crossed St. Thomas and then Puerto Rico inside one
# six-hour step. Before the first was told apart from the second, the St.
# Thomas landfall was filed under Puerto Rico.
narciso = sorted((row for row in landfalls if row["storm_id"] == "AL091867"), key=lambda row: row["t"])
assert [row["state"] for row in narciso] == ["U.S. Virgin Islands", "Puerto Rico"], narciso
assert all(row["inferred"] for row in narciso), narciso

# Nothing in the Bahamas, Cuba or Bermuda came in with the islands: every
# landfall is still within the reach of the state it is filed under.
for row in landfalls:
    if row["inferred"]:
        continue
    state = us_landfall_state({"lon": row["lon"], "lat": row["lat"], "rec": "L"}, states, foreign_islands)
    assert state == row["state"], f"{row['storm_id']} {row['t']}: filed under {row['state']}, lookup says {state!r}"

print(
    "landfall attribution ok "
    f"({len(FLORIDA_KEYS)} Keys and Dry Tortugas records, {len(VIRGIN_ISLANDS)} in the U.S. Virgin Islands, "
    f"{len(NOT_UNITED_STATES)} beside them kept out)"
)
