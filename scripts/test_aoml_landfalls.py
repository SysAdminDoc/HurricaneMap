"""Offline contract tests for the AOML parser and HURDAT2 C guard."""

from __future__ import annotations

import json

from build_aoml_landfalls import OUTPUT_PATH, SOURCE_PATH, check_payload, parse_records
from preprocess_hurdat2 import hold_to_rating, infer_landfall_candidates


payload = json.loads(OUTPUT_PATH.read_text(encoding="utf-8"))
raw = SOURCE_PATH.read_bytes()
records = parse_records(raw.decode("iso-8859-1"))
check_payload(payload)

assert len(records) == len(payload["records"]) >= 300
assert len({record["id"] for record in records}) == len(records)
alicia = next(record for record in records if record["storm_id"] == "AL031983")
assert (alicia["name"], alicia["t"], alicia["category"], alicia["states_affected"]) == (
    "Alicia", "1983-08-18T07:00:00Z", 3, ["CTX3"]
)
closest = next(record for record in records if "*" in record["markers"])
assert closest["direct_landfall"] is False
# Scored over every year the table gives a position for, which is the whole
# published record. It used to be 1983-1990: sixteen rows at a perfect score,
# which said nothing about whether the atlas is right.
validation = payload["validation"]
scope = validation["scope"]
assert scope["start_year"] == 1851 and scope["end_year"] == 2024, scope
assert scope["minimum_category"] == 1

detected = validation["detected"]
# 1976-1982 is scored by state below, so its landfalls are not counted here.
assert detected["record_count"] == 358, detected
assert validation["ground_truth"]["record_count"] == 359, validation["ground_truth"]
assert detected["matched_count"] == 344, detected

# Floors, not equalities: a HURDAT2 refresh moves the counts, and this has to
# fail when the atlas gets worse rather than whenever it changes at all.
assert detected["recall"] >= 0.95, f"recall fell to {detected['recall']}"
assert detected["precision"] >= 0.92, f"precision fell to {detected['precision']}"

per_decade = validation["per_decade"]
assert len(per_decade) == 18, len(per_decade)
assert all(row["recall"] is None or row["recall"] >= 0.8 for row in per_decade), [
    (row["decade"], row["recall"]) for row in per_decade if row["recall"] is not None and row["recall"] < 0.8
]

# Every unmatched reference row is named, so a person can go and look at it.
missed = validation["missed_reference_rows"]
assert len(missed) == validation["ground_truth"]["record_count"] - detected["matched_count"] == 15, len(missed)
assert all(row["storm_id"] and row["year"] and row["t"] for row in missed), missed[:3]

# HURDAT2 marks no landfalls for 1976-1982 and the detailed table skips those
# years, so the inferred ones are scored against AOML's category per state.
reference = payload["state_reference"]
assert reference["year_range"] == [1976, 1982] and reference["years_without_hurricane"] == [1978, 1981, 1982]
ratings = {
    row["name"]: {rating["state"]: rating["category"] for rating in row["states"]}
    for row in reference["records"]
}
assert ratings == {
    "BELLE": {"New York": 1},
    "BABE": {"Louisiana": 1},
    "BOB": {"Louisiana": 1},
    "DAVID": {"Florida": 2, "Georgia": 2, "South Carolina": 2},
    "FREDERIC": {"Alabama": 3, "Mississippi": 3},
    "ALLEN": {"Texas": 3},
}, ratings
inferred = validation["inferred"]
assert inferred["hurricane_strength_candidate_count"] == inferred["matched_count"] == 7, inferred
assert inferred["unscoreable_candidate_count"] == 0, inferred
# The two states with no landfall to find: both hurricanes got there overland.
assert [(row["name"], row["state"]) for row in inferred["unmatched_state_ratings"]] == [
    ("DAVID", "South Carolina"), ("FREDERIC", "Mississippi"),
], inferred["unmatched_state_ratings"]

landfalls = json.loads((OUTPUT_PATH.parent / "landfalls.json").read_text(encoding="utf-8"))
published = {}
for row in landfalls:
    if 1976 <= row["year"] <= 1982 and row["category"] >= 1:
        published.setdefault(row["name"], {})[row["state"]] = row["category"]
assert sum(row["name"] == "DAVID" and row["state"] == "Florida" for row in landfalls) == 1
# Tropical storms at the coast that were depressions by their first fix inland.
assert [(row["name"], row["state"], row["wind"]) for row in landfalls
        if row["storm_id"] in ("AL091978", "AL121979", "AL061981")] == [
    ("DEBRA", "Louisiana", 50), ("ELENA", "Texas", 35), ("BRET", "Virginia", 50),
]
assert published == {
    "BELLE": {"New York": 1},
    "BABE": {"Louisiana": 1},
    "BOB": {"Louisiana": 1},
    "DAVID": {"Florida": 2, "Georgia": 2},
    "FREDERIC": {"Alabama": 3},
    "ALLEN": {"Texas": 3},
}, published

states = [{
    "name": "Test",
    "bbox": (0, 0, 10, 10),
    "polys": [[[(0, 0), (10, 0), (10, 10), (0, 10), (0, 0)]]],
}]
# A state sits on land, so the mask says so over the same square. Without it the
# inference would read the whole fixture as ocean and the C guard would be the
# only thing left standing between the track and a candidate, which is less than
# this is meant to prove.
mask = {"ring": [[0, 0], [10, 0], [10, 10], [0, 10]], "window": [0, 0, 10, 10]}
track = [
    {"rec": "", "t": "2026-01-01T00:00:00Z", "lat": -1, "lon": 5, "wind": 70, "pres": 990, "status": "HU"},
    {"rec": "C", "t": "2026-01-01T06:00:00Z", "lat": 5, "lon": 5, "wind": 70, "pres": 990, "status": "HU"},
    {"rec": "", "t": "2026-01-01T12:00:00Z", "lat": -1, "lon": 5, "wind": 70, "pres": 990, "status": "HU"},
]
assert infer_landfall_candidates(track, states, "AL", mask) == []

# --- the crossing rule ------------------------------------------------------
#
# A landfall belongs to the country the storm came ashore in. Reading "not
# inside a US state polygon" as "over water" put six landfalls in the atlas that
# were in Tamaulipas, and three more crossed the Rio Grande hours after coming
# ashore in Mexico. Both fixtures below are the same shape as that: a square of
# land with the state in one corner of it, so the state has a coast on two sides
# and an inland border on the other two.
LAND = {"ring": [[0, 0], [20, 0], [20, 20], [0, 20]], "window": [-1, -1, 21, 21]}
COASTAL_STATE = [{
    "name": "Coastal",
    "bbox": (10, 10, 20, 20),
    "polys": [[[(10, 10), (20, 10), (20, 20), (10, 20), (10, 10)]]],
}]


def fix(lat, lon, hours):
    return {
        "rec": "", "t": "2026-01-0%dT00:00:00Z" % (hours + 1),
        "lat": lat, "lon": lon, "wind": 70, "pres": 990, "status": "HU",
    }


# Ashore on the far coast, then inland across the state's land border. The
# crossing is at 0N 5E, more than a thousand kilometres from the state, so this
# is the Rio Grande case and it is not a landfall on this state.
overland = [fix(-5, 5, 0), fix(5, 5, 1), fix(15, 15, 2)]
assert infer_landfall_candidates(overland, COASTAL_STATE, "AL", LAND) == [], (
    "a track that came ashore a continent away and crossed a land border is not a landfall"
)

# The same state, entered from the sea over its own coast. The crossing is on
# the state boundary itself, so this one stands: without it the assertion above
# would pass for a rule that simply refuses everything.
from_the_sea = [fix(25, 15, 0), fix(15, 15, 1)]
coastal = infer_landfall_candidates(from_the_sea, COASTAL_STATE, "AL", LAND)
assert len(coastal) == 1, f"a track crossing the state's own coast is a landfall: {coastal}"
assert coastal[0]["state"] == "Coastal"
assert coastal[0]["inferred"] is True

# With no mask coverage the rule has nothing to judge and must not refuse: the
# window here excludes the whole fixture, which is what a track outside the
# mask's region looks like.
elsewhere = {"ring": LAND["ring"], "window": [100, 100, 110, 110]}
assert len(infer_landfall_candidates(from_the_sea, COASTAL_STATE, "AL", elsewhere)) == 1, (
    "a track the mask cannot speak to keeps the behaviour it had before the mask existed"
)

# An interpolated landfall carries an interpolated moment. Both branches of the
# inference place a landfall between two fixes, and both interpolate the
# position, the wind and the pressure to get there. The graze branch was still
# copying the later fix's timestamp, which put nine records in the atlas up to
# 5 h 24 min late: Iniki 1992 was stamped 06:00Z when it crossed Kauai at 01:48.
#
# Both endpoints here are outside the state, and the fifth sample along the
# segment is the first one inside it, so the landfall is half way along a
# 24-hour segment and its moment has to be 12:00Z on the first day.
graze = [fix(24.5, 11, 0), fix(14.5, 21, 1)]
grazed = infer_landfall_candidates(graze, COASTAL_STATE, "AL", LAND)
assert len(grazed) == 1, f"a segment that grazes the state is a landfall: {grazed}"
assert grazed[0]["lat"] == 19.5 and grazed[0]["lon"] == 16.0, grazed[0]
assert grazed[0]["t"] == "2026-01-01T12:00:00Z", (
    f"the moment must be interpolated with the position, not copied: {grazed[0]['t']}"
)

# --- strength at the coast ----------------------------------------------------
#
# A storm that is weaker at the next fix lost that strength ashore. Spread evenly
# along the segment, the loss made Belle 1976 a tropical storm at landfall.
sea = {**fix(25, 15, 0), "wind": 80, "pres": 977}
weaker = infer_landfall_candidates([sea, {**fix(15, 15, 1), "wind": 60, "pres": 983}], COASTAL_STATE, "AL", LAND)
assert [(row["wind"], row["pres"], row["category"]) for row in weaker] == [(80, 977, 1)], weaker
stronger = infer_landfall_candidates([sea, {**fix(15, 15, 1), "wind": 100, "pres": 957}], COASTAL_STATE, "AL", LAND)
assert [(row["wind"], row["pres"]) for row in stronger] == [(90, 967)], stronger
# A pressure HURDAT2 leaves blank is not zero. Averaging it in gave Betsy 1956
# a landfall at 883 mb.
blank = infer_landfall_candidates([{**sea, "pres": None}, {**fix(15, 15, 1), "pres": 979}], COASTAL_STATE, "AL", LAND)
assert blank[0]["pres"] == 979, blank
# The landfall is on the coast it crossed, not at the inland fix after it.
assert (weaker[0]["lat"], weaker[0]["lon"], weaker[0]["t"]) == (20.0, 15.0, "2026-01-01T12:00:00Z"), weaker

# What counts is the strength at the coast: a storm that is a depression by its
# first fix inland still came ashore as a tropical storm. One that was already a
# depression at sea did not.
storm_at_sea = {**sea, "wind": 50, "status": "TS"}
inland_depression = {**fix(15, 15, 1), "wind": 30, "status": "TD"}
spent = infer_landfall_candidates([storm_at_sea, inland_depression], COASTAL_STATE, "AL", LAND)
assert [(row["wind"], row["status"]) for row in spent] == [(50, "TS")], spent
assert infer_landfall_candidates([{**storm_at_sea, "wind": 30, "status": "TD"}, inland_depression], COASTAL_STATE, "AL", LAND) == []

# Positions are rounded to a tenth of a degree. One that far off the coast isn't
# evidence that a storm left it; one well out to sea is.
hugging = [sea, fix(15, 15, 1), fix(20.04, 15, 2), fix(15, 16, 3)]
assert len(infer_landfall_candidates(hugging, COASTAL_STATE, "AL", LAND)) == 1
left = [sea, fix(15, 15, 1), fix(21, 15, 2), fix(15, 16, 3)]
assert len(infer_landfall_candidates(left, COASTAL_STATE, "AL", LAND)) == 2

# An inferred landfall never outranks AOML's category for that state.
offshore = {"wind": 115, "category": 4}
hold_to_rating(offshore, 3)
assert offshore == {"wind": 110, "category": 3}
hold_to_rating(offshore, 4)
hold_to_rating(offshore, None)
assert offshore == {"wind": 110, "category": 3}

print("AOML landfall contracts ok (parser, metrics, marker filtering, C guard, and the crossing rule)")
