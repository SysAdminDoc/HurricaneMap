#!/usr/bin/env python3
"""Build the checked-in AOML continental U.S. landfall ground-truth artifact.

The AOML page is a human-oriented HTML table rather than an API.  This builder
keeps the exact source bytes beside the normalized JSON so a release can be
revalidated without network access.  Network access is only used with the
explicit ``--fetch`` flag.  AOML refuses scripted downloads, so ``--source-dir``
takes the two pages as a browser saved them instead.
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import html
import json
import math
import re
import shutil
import urllib.request
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path

from preprocess_hurdat2 import ATL_FILE, parse_hurdat2
from preprocess_hurdat2 import haversine_km as shared_haversine_km

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
# AOML took both pages down after revising them in September 2026, so what is
# cited and fetched is the archived copy of that revision.
ORIGINAL_URL = "https://www.aoml.noaa.gov/hrd/hurdat/UShurrs_detailed.html"
SOURCE_URL = f"https://web.archive.org/web/20261006170214/{ORIGINAL_URL}"
SOURCE_PATH = DATA / "aoml-us-landfalls.html"
# AOML's other table: a category for every state a hurricane reached, with no
# positions. It covers the years the detailed table skips.
STATE_ORIGINAL_URL = "https://www.aoml.noaa.gov/hrd/hurdat/All_U.S._Hurricanes.html"
STATE_SOURCE_URL = f"https://web.archive.org/web/20261014113457/{STATE_ORIGINAL_URL}"
STATE_SOURCE_PATH = DATA / "aoml-all-us-hurricanes.html"
OUTPUT_PATH = DATA / "aoml-landfalls.json"
# A browser names a saved page after its title, so that is how a saved copy is
# recognized. A file named after the address is held to the same title.
PAGES = (
    {"label": "AOML's detailed landfall table", "path": SOURCE_PATH, "original_url": ORIGINAL_URL,
     "title": "Detailed List of UD hurricane landfalls"},
    {"label": "AOML's list of all U.S. hurricanes", "path": STATE_SOURCE_PATH, "original_url": STATE_ORIGINAL_URL,
     "title": "US hurricane landfalls"},
)
ENCODING = "iso-8859-1"
MATCH_TIME_HOURS = 12
MATCH_DISTANCE_KM = 125
# The scored scope is every year the AOML table gives a position for, which is
# the whole published record. It used to be 1983-1990: sixteen rows, scored
# 100% precision and 100% recall, and was not a defensible basis for the claim
# that the inferred landfalls are right. The bar for a citable atlas is the one
# HUTrackDB publishes, a delta over the entire record.
GROUND_TRUTH_MIN_CATEGORY = 1
NON_CONTINENTAL_STATES = {
    "Alaska",
    "American Samoa",
    "Guam",
    "Hawaii",
    "Northern Mariana Islands",
    "Puerto Rico",
    "U.S. Virgin Islands",
}


STATE_NAMES = {
    "AL": "Alabama", "CT": "Connecticut", "DE": "Delaware", "FL": "Florida", "GA": "Georgia",
    "LA": "Louisiana", "MA": "Massachusetts", "MD": "Maryland", "ME": "Maine", "MS": "Mississippi",
    "NC": "North Carolina", "NH": "New Hampshire", "NJ": "New Jersey", "NY": "New York",
    "PA": "Pennsylvania", "RI": "Rhode Island", "SC": "South Carolina", "TX": "Texas", "VA": "Virginia",
}


class TableParser(HTMLParser):
    """Collect table rows while tolerating the page's legacy omitted td tags."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.rows: list[list[str]] = []
        self._row: list[str] | None = None
        self._cell: list[str] | None = None

    def _finish_cell(self) -> None:
        if self._cell is None or self._row is None:
            return
        value = " ".join("".join(self._cell).replace("\xa0", " ").split())
        self._row.append(value)
        self._cell = None

    def _finish_row(self) -> None:
        self._finish_cell()
        if self._row is not None and self._row:
            self.rows.append(self._row)
        self._row = None

    def handle_starttag(self, tag: str, attrs) -> None:  # noqa: ANN001 - HTMLParser API
        tag = tag.lower()
        if tag == "tr":
            self._finish_row()
            self._row = []
        elif tag == "td":
            if self._row is None:
                return
            self._finish_cell()
            self._cell = []
        elif tag == "br" and self._cell is not None:
            self._cell.append(" ")

    def handle_endtag(self, tag: str) -> None:
        tag = tag.lower()
        if tag == "td":
            self._finish_cell()
        elif tag == "tr":
            self._finish_row()

    def handle_data(self, data: str) -> None:
        if self._cell is not None:
            self._cell.append(data)


def sha256_bytes(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def normalize_generated_at(value: str) -> str:
    candidate = str(value or "").strip()
    if not candidate:
        raise ValueError("--generated-at is required; pass an explicit ISO-8601 timestamp")
    try:
        parsed = datetime.fromisoformat(candidate.replace("Z", "+00:00"))
    except ValueError as exc:
        raise ValueError(f"--generated-at is not a valid ISO-8601 timestamp: {candidate}") from exc
    if parsed.tzinfo is None:
        raise ValueError("--generated-at must include a timezone, for example 2026-08-03T00:00:00Z")
    return parsed.astimezone(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def fetch_source(url: str, path: Path) -> None:
    # The id_ form is the page as AOML served it, without the archive's toolbar.
    raw_url = re.sub(r"(/web/\d+)/", r"\1id_/", url)
    request = urllib.request.Request(raw_url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(request, timeout=60) as response:
        raw = response.read()
    if raw[:2] == b"\x1f\x8b":
        raw = gzip.decompress(raw)
    path.write_bytes(raw)
    print(f"fetched {raw_url} ({len(raw):,} bytes)")


def load_sources(fetch: bool = False) -> tuple[bytes, bytes]:
    pages = ((SOURCE_URL, SOURCE_PATH), (STATE_SOURCE_URL, STATE_SOURCE_PATH))
    for url, path in pages:
        if fetch:
            fetch_source(url, path)
        if not path.is_file():
            raise FileNotFoundError(f"{path.relative_to(ROOT)} is missing; rerun with --fetch")
    return tuple(path.read_bytes() for _, path in pages)


def page_title(raw: bytes) -> str:
    match = re.search(rb"<title>(.*?)</title>", raw, flags=re.IGNORECASE | re.DOTALL)
    return " ".join(match.group(1).decode(ENCODING).split()) if match else ""


def read_saved_copies(source_dir: Path) -> dict[Path, dict]:
    """Each page's bytes and saved date, from the copies a browser saved in source_dir."""
    if not source_dir.is_dir():
        raise FileNotFoundError(f"--source-dir {source_dir} is not a folder")
    found: dict[Path, dict] = {}
    for file in sorted(source_dir.iterdir()):
        if file.suffix.lower() not in {".html", ".htm"} or not file.is_file():
            continue
        raw = file.read_bytes()
        title = page_title(raw)
        page = next((page for page in PAGES if page["title"] == title), None)
        named = next((page for page in PAGES if file.name == page["original_url"].rsplit("/", 1)[1]), None)
        if page is None and named is None:
            continue
        if page is None:
            raise ValueError(f"{file.name} is not {named['label']}: its title is {title!r}, not {named['title']!r}")
        if page["path"] in found:
            raise ValueError(f"{found[page['path']]['file'].name} and {file.name} are both {page['label']}; keep one")
        saved = datetime.fromtimestamp(file.stat().st_mtime, timezone.utc).date().isoformat()
        found[page["path"]] = {"file": file, "raw": raw, "url": page["original_url"], "saved_date": saved}
    for page in PAGES:
        if page["path"] not in found:
            raise FileNotFoundError(
                f"no saved copy of {page['label']} in {source_dir}: open {page['original_url']} in a browser "
                f"and save it as HTML only (its title is {page['title']!r})"
            )
    detailed, state = found[SOURCE_PATH], found[STATE_SOURCE_PATH]
    try:
        ranges = source_metadata(detailed["raw"].decode(ENCODING), detailed["raw"])["coverage_year_ranges"]
        if not parse_records(detailed["raw"].decode(ENCODING)):
            raise ValueError("it has no landfall rows")
    except ValueError as exc:
        raise ValueError(f"{detailed['file'].name} is not a usable copy of {PAGES[0]['label']}: {exc}") from exc
    try:
        build_state_reference(state["raw"], ranges)
    except ValueError as exc:
        raise ValueError(f"{state['file'].name} is not a usable copy of {PAGES[1]['label']}: {exc}") from exc
    return found


def saved_provenance(payload: dict | None) -> dict[Path, dict]:
    """The address and saved date an earlier --source-dir build recorded, for files still holding those bytes."""
    provenance: dict[Path, dict] = {}
    if not payload:
        return provenance
    for path, source in ((SOURCE_PATH, payload.get("source") or {}), (STATE_SOURCE_PATH, (payload.get("state_reference") or {}).get("source") or {})):
        if source.get("saved_date") and path.is_file() and sha256_bytes(path.read_bytes()) == source.get("sha256"):
            provenance[path] = {"url": source["url"], "saved_date": source["saved_date"]}
    return provenance


def with_provenance(source: dict, provenance: dict | None) -> dict:
    """A saved copy cites the page it was saved from and the day, in place of the archive capture."""
    if not provenance:
        return source
    out = {}
    for key, value in source.items():
        out[key] = provenance["url"] if key == "url" else value
        if key == "source_date":
            out["saved_date"] = provenance["saved_date"]
    return out


def parse_number(value: str, *, integer: bool = False):
    text = value.strip().replace(",", "")
    if not text or text.upper() in {"---", "----", "N/A", "NA", "NONE", "-"}:
        return None
    try:
        number = float(text)
    except ValueError as exc:
        raise ValueError(f"invalid numeric value {value!r}") from exc
    if not math.isfinite(number):
        raise ValueError(f"invalid numeric value {value!r}")
    return int(number) if integer else number


def parse_pressure(value: str):
    text = value.strip()
    estimated = text.startswith("(") and text.endswith(")")
    if estimated:
        text = text[1:-1]
    return parse_number(text, integer=True), estimated


def parse_coordinate(value: str, suffixes: str) -> float:
    match = re.fullmatch(r"([+-]?\d+(?:\.\d+)?)([NSEW])", value.strip().upper())
    if not match or match.group(2) not in suffixes:
        raise ValueError(f"invalid coordinate {value!r}")
    number = float(match.group(1))
    if match.group(2) in "SW":
        number = -number
    return number


def parse_category(value: str):
    text = value.strip().upper()
    if text in {"TS", "TROPICAL STORM"}:
        return -1
    if text in {"TD", "TROPICAL DEPRESSION"}:
        return 0
    return parse_number(text, integer=True)


def parse_source_date(value: str) -> tuple[datetime, list[str]]:
    match = re.fullmatch(r"(\d{1,2}/\d{1,2}/\d{4})\s*([\$#&%*]*)", value.strip())
    if not match:
        raise ValueError(f"invalid AOML date {value!r}")
    date = datetime.strptime(match.group(1), "%m/%d/%Y")
    markers = list(dict.fromkeys(match.group(2)))
    return date, markers


def normalize_name(value: str):
    text = html.unescape(value).strip().strip('"').strip()
    if text.upper() in {"", "---", "---------------", "NONE", "UNNAMED"}:
        return None
    return text


def page_revision(text: str) -> tuple[str, str]:
    """The revision a page declares, and the first of that month as a date."""
    revision_match = re.search(r"Revised in\s+([^<.)]+)", text, flags=re.IGNORECASE)
    revision = " ".join((revision_match.group(1) if revision_match else "").split())
    if not revision:
        raise ValueError("AOML page did not declare a revision")
    month_match = re.search(r"(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{4})", revision, flags=re.IGNORECASE)
    if month_match:
        source_date = datetime.strptime(f"{month_match.group(1)} {month_match.group(2)}", "%B %Y").date().replace(day=1).isoformat()
    else:
        source_date = f"{datetime.now(timezone.utc).year:04d}-01-01"
    return revision, source_date


def source_metadata(text: str, raw: bytes) -> dict:
    coverage_match = re.search(r"(\d{4})-(\d{4}),\s*(\d{4})-(\d{4})", text)
    if not coverage_match:
        raise ValueError("AOML page did not declare its coverage ranges")
    revision, source_date = page_revision(text)
    return {
        "url": SOURCE_URL,
        "original_url": ORIGINAL_URL,
        "local_path": SOURCE_PATH.relative_to(ROOT).as_posix(),
        "source_date": source_date,
        "revision": revision,
        "sha256": sha256_bytes(raw),
        "bytes": len(raw),
        "encoding": "ISO-8859-1",
        "coverage_year_ranges": [
            [int(coverage_match.group(1)), int(coverage_match.group(2))],
            [int(coverage_match.group(3)), int(coverage_match.group(4))],
        ],
    }


def parse_records(text: str) -> list[dict]:
    parser = TableParser()
    parser.feed(text)
    records = []
    for cells in parser.rows:
        if len(cells) != 13 or not re.fullmatch(r"\d+", cells[0]):
            continue
        if not re.search(r"\d{1,2}/\d{1,2}/\d{4}", cells[1]):
            continue
        storm_number = int(cells[0])
        date, markers = parse_source_date(cells[1])
        time_match = re.fullmatch(r"(\d{2})(\d{2})Z", cells[2].strip().upper())
        if not time_match:
            raise ValueError(f"invalid AOML time {cells[2]!r} on {cells[1]!r}")
        timestamp = date.replace(
            hour=int(time_match.group(1)),
            minute=int(time_match.group(2)),
            tzinfo=timezone.utc,
        )
        lat = parse_coordinate(cells[3], "NS")
        lon = parse_coordinate(cells[4], "EW")
        max_wind = parse_number(cells[5], integer=True)
        category = parse_category(cells[6])
        central_pressure, central_pressure_estimated = parse_pressure(cells[8])
        states = [state.strip() for state in cells[11].split(",") if state.strip()]
        year = date.year
        storm_id = f"AL{storm_number:02d}{year}"
        timestamp_text = timestamp.isoformat().replace("+00:00", "Z")
        record_id = f"{storm_id}-{timestamp.strftime('%Y%m%d%H%M')}-{lat:.1f}-{lon:.1f}"
        records.append({
            "id": record_id,
            "storm_id": storm_id,
            "storm_number": storm_number,
            "name": normalize_name(cells[12]),
            "year": year,
            "t": timestamp_text,
            "lat": lat,
            "lon": lon,
            "max_wind_kt": max_wind,
            "category": category,
            "rmw_nm": parse_number(cells[7], integer=True),
            "central_pressure_mb": central_pressure,
            "central_pressure_estimated": central_pressure_estimated,
            "oci_mb": parse_number(cells[9], integer=True),
            "size_nm": parse_number(cells[10], integer=True),
            "states_raw": cells[11],
            "states_affected": states,
            "markers": markers,
            "direct_landfall": not any(marker in {"*", "#"} for marker in markers),
        })
    if not records:
        raise ValueError("AOML page yielded no detailed landfall rows")
    return records


def hurdat2_landfalls() -> dict[str, dict]:
    """Every landfall record in the Atlantic HURDAT2 file, by storm."""
    storms = {}
    for storm in parse_hurdat2(ATL_FILE, "AL"):
        marked = [rec for rec in storm["track"] if rec["rec"] == "L"]
        if marked:
            storms[storm["id"]] = {"name": storm["name"], "year": storm["year"], "landfalls": marked}
    return storms


def within_matching_window(a: dict, b: dict) -> bool:
    """Whether two positioned records are the same event by the scoring rule."""
    first = datetime.fromisoformat(a["t"].replace("Z", "+00:00"))
    second = datetime.fromisoformat(b["t"].replace("Z", "+00:00"))
    hours = abs((first - second).total_seconds()) / 3600
    return hours <= MATCH_TIME_HOURS and haversine_km(a, b) <= MATCH_DISTANCE_KM


def same_place(row: dict, rec: dict) -> bool:
    """The same position to the tenth of a degree both sources state."""
    return abs(row["lat"] - rec["lat"]) < 0.05 and abs(row["lon"] - rec["lon"]) < 0.05


def reconcile_with_hurdat2(records: list[dict], storms: dict[str, dict]) -> None:
    """Pair a row whose number or date finds no HURDAT2 landfall with the one it describes.

    Three rows of AOML's table carry a slip. Idalia
    2023 is numbered 9, which is Harold. Nicholas 2021 is dated September 29,
    fifteen days after it came ashore, and the 1947 Fort Lauderdale hurricane a
    day early. Each was scored as a landfall the atlas missed, and the methods
    page named Harold for Idalia's landfall.

    A row is touched only when HURDAT2 marks no landfall for its storm inside
    the matching window, and only when exactly one HURDAT2 landfall has the
    row's position and its hour and minute: on another storm of that name and
    year, or on another date of the same storm. A real disagreement about
    where or when a storm came ashore has neither, and is left to be counted.

    The row then takes HURDAT2's number or date, and `correction` keeps what
    AOML printed.
    """
    for row in records:
        if not row["direct_landfall"] or row.get("lat") is None or row.get("lon") is None:
            continue
        storm = storms.get(row["storm_id"])
        if storm and any(within_matching_window(row, rec) for rec in storm["landfalls"]):
            continue
        name = (row["name"] or "").upper()
        renumbered = [
            storm_id for storm_id, other in storms.items()
            if name and other["year"] == row["year"] and other["name"].upper() == name and storm_id != row["storm_id"]
            and any(rec["t"] == row["t"] and same_place(row, rec) for rec in other["landfalls"])
        ]
        redated = [
            rec["t"] for rec in (storm["landfalls"] if storm and name in ("", storm["name"].upper()) else [])
            if rec["t"][11:] == row["t"][11:] and rec["t"][:4] == row["t"][:4] and same_place(row, rec)
        ]
        if len(renumbered) == 1:
            number = int(renumbered[0][2:4])
            row["correction"] = {"field": "storm_number", "aoml": row["storm_number"], "hurdat2": number}
            row["storm_number"], row["storm_id"] = number, renumbered[0]
        elif len(redated) == 1:
            row["correction"] = {"field": "date", "aoml": row["t"][:10], "hurdat2": redated[0][:10]}
            row["t"] = redated[0]
        else:
            continue
        stamp = row["t"][:16].replace("-", "").replace("T", "").replace(":", "")
        row["id"] = f"{row['storm_id']}-{stamp}-{row['lat']:.1f}-{row['lon']:.1f}"


def before_landfall_rows(records: list[dict]) -> list[tuple[dict, dict]]:
    """Rows marked % whose landfall the table lists too, each with that landfall.

    The % marker means the strongest winds reached the coast well before the
    centre did. Four of the five rows that carry it are the storm's only row.
    Erin 1995 has two: 85 kt at 1330Z and the landfall itself at 1600Z, 46 km
    on. Those are one landfall described twice, and scoring both asked the
    atlas for a landfall that did not happen.
    """
    positioned = [row for row in records if row["direct_landfall"] and row.get("lat") is not None and row.get("lon") is not None]
    pairs = []
    for row in positioned:
        if "%" not in row["markers"]:
            continue
        landfall = next((
            other for other in positioned
            if other["storm_id"] == row["storm_id"] and "%" not in other["markers"] and within_matching_window(row, other)
        ), None)
        if landfall:
            pairs.append((row, landfall))
    return pairs


def parse_state_ratings(value: str) -> list[dict]:
    """``FL, SE2, NE2; I-GA, 2`` as one rating per state, the highest in it."""
    ratings = []
    for part in value.split(";"):
        match = re.fullmatch(r"[*&#]?\s*(I-)?([A-Z]{2})\s*,?\s*(.+)", part.strip())
        if not match or match.group(2) not in STATE_NAMES:
            raise ValueError(f"invalid AOML state list {value!r}")
        categories = re.findall(r"[1-5]", match.group(3))
        if not categories:
            raise ValueError(f"no category for {match.group(2)} in {value!r}")
        ratings.append({
            "state": STATE_NAMES[match.group(2)],
            "category": max(map(int, categories)),
            "inland": bool(match.group(1)),
        })
    return ratings


def build_state_reference(raw: bytes, coverage_year_ranges: list[list[int]], provenance: dict | None = None) -> dict:
    """AOML's rating per state for the years its detailed table leaves out."""
    text = raw.decode(ENCODING)
    revision, source_date = page_revision(text)
    first_year, last_year = coverage_year_ranges[0][1] + 1, coverage_year_ranges[1][0] - 1
    parser = TableParser()
    parser.feed(text)
    records, years_without = [], []
    for cells in parser.rows:
        if not cells or not re.fullmatch(r"\d{4}", cells[0]) or not first_year <= int(cells[0]) <= last_year:
            continue
        year = int(cells[0])
        if len(cells) == 2 and cells[1] == "None":
            years_without.append(year)
            continue
        if len(cells) != 7:
            raise ValueError(f"unexpected AOML state row {cells!r}")
        records.append({
            "year": year,
            "name": cells[6].upper(),
            "category": parse_number(cells[3], integer=True),
            "central_pressure_mb": parse_number(cells[4], integer=True),
            "states": parse_state_ratings(cells[2]),
        })
    if {row["year"] for row in records} | set(years_without) != set(range(first_year, last_year + 1)):
        raise ValueError(f"AOML state table does not cover every year from {first_year} to {last_year}")
    return {
        "source": with_provenance({
            "url": STATE_SOURCE_URL,
            "original_url": STATE_ORIGINAL_URL,
            "local_path": STATE_SOURCE_PATH.relative_to(ROOT).as_posix(),
            "source_date": source_date,
            "revision": revision,
            "sha256": sha256_bytes(raw),
            "bytes": len(raw),
            "encoding": "ISO-8859-1",
        }, provenance),
        "year_range": [first_year, last_year],
        "years_without_hurricane": years_without,
        "records": records,
    }


def haversine_km(a: dict, b: dict) -> float:
    """Distance between two positioned records.

    A private copy of the haversine lived here, with the Earth radius written
    out a fourth time and nothing holding it to the reference vectors the other
    copies are pinned to. It delegates now, so test:geodesy covers it.
    """
    return shared_haversine_km(a["lat"], a["lon"], b["lat"], b["lon"])


def match_records(truth: list[dict], predictions: list[dict]) -> list[tuple[dict, dict]]:
    pairs = []
    for truth_record in truth:
        truth_time = datetime.fromisoformat(truth_record["t"].replace("Z", "+00:00"))
        for prediction in predictions:
            if prediction.get("storm_id") != truth_record.get("storm_id"):
                continue
            prediction_time = datetime.fromisoformat(prediction["t"].replace("Z", "+00:00"))
            time_hours = abs((prediction_time - truth_time).total_seconds()) / 3600
            distance_km = haversine_km(truth_record, prediction)
            if time_hours <= MATCH_TIME_HOURS and distance_km <= MATCH_DISTANCE_KM:
                pairs.append((time_hours, distance_km, truth_record, prediction))
    pairs.sort(key=lambda pair: (pair[0], pair[1], pair[2]["id"], pair[3].get("t", "")))
    matched_truth = set()
    matched_predictions = set()
    matches = []
    for _, _, truth_record, prediction in pairs:
        truth_id = truth_record["id"]
        prediction_id = (prediction.get("storm_id"), prediction.get("t"), prediction.get("lat"), prediction.get("lon"))
        if truth_id in matched_truth or prediction_id in matched_predictions:
            continue
        matched_truth.add(truth_id)
        matched_predictions.add(prediction_id)
        matches.append((truth_record, prediction))
    return matches


def ratio(numerator: int, denominator: int):
    return round(numerator / denominator, 6) if denominator else None


def scored_year_span(records: list[dict]) -> tuple[int, int]:
    """The years the table can actually be scored over.

    A reference row is only usable as ground truth if it carries a position to
    match against, so the span is derived from the data rather than written down
    and left to rot when AOML revises the page.
    """
    positioned = [row for row in records if row.get("lat") is not None and row.get("lon") is not None]
    if not positioned:
        raise RuntimeError("no AOML reference row carries a position; nothing can be scored")
    return min(row["year"] for row in positioned), max(row["year"] for row in positioned)


def build_validation(records: list[dict], state_reference: dict) -> dict:
    try:
        landfalls = json.loads((DATA / "landfalls.json").read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise RuntimeError("data/landfalls.json is required before building AOML validation") from exc
    if not isinstance(landfalls, list):
        raise RuntimeError("data/landfalls.json must contain an array")

    start_year, end_year = scored_year_span(records)
    in_scope = lambda row: start_year <= row.get("year", 0) <= end_year
    before_landfall = before_landfall_rows(records)
    described_twice = {id(row) for row, _ in before_landfall}
    truth = [
        row for row in records
        if in_scope(row)
        and row["direct_landfall"]
        and id(row) not in described_twice
        and (row["category"] or 0) >= GROUND_TRUTH_MIN_CATEGORY
        and row.get("lat") is not None
        and row.get("lon") is not None
    ]
    # The detailed table leaves these years out, so nothing in them can match it.
    # They are scored by state further down instead.
    first_year, last_year = state_reference["year_range"]
    predictions = [
        row for row in landfalls
        if in_scope(row) and not first_year <= row["year"] <= last_year
        and row.get("category", 0) >= GROUND_TRUTH_MIN_CATEGORY
        and row.get("state") not in NON_CONTINENTAL_STATES
    ]
    matches = match_records(truth, predictions)
    inferred = [row for row in landfalls if in_scope(row) and row.get("inferred") is True]
    inferred_hurricane = [row for row in inferred if row.get("category", 0) >= GROUND_TRUTH_MIN_CATEGORY and row.get("state") not in NON_CONTINENTAL_STATES]

    # HURDAT2 marks no landfalls for 1976-1982, which is what the inferred pass
    # exists to recover, and the detailed table skips the same years. AOML's
    # state table does not, so an inferred landfall there is right when AOML
    # gives that storm the same category in that state.
    ratings = {
        (row["year"], row["name"], rating["state"]): rating["category"]
        for row in state_reference["records"] for rating in row["states"]
    }
    covered_years = {row["year"] for row in records if row.get("lat") is not None and row.get("lon") is not None}
    by_state = [row for row in inferred_hurricane if first_year <= row["year"] <= last_year]
    by_position = [row for row in inferred_hurricane if row["year"] in covered_years]
    inferred_unscoreable = len(inferred_hurricane) - len(by_state) - len(by_position)
    # One rating vouches for one landfall, so a second in the same state is a miss.
    rated_states_matched = {
        (row["year"], row["name"], row["state"]) for row in by_state
        if ratings.get((row["year"], row["name"], row["state"])) == row["category"]
    }
    inferred_matched = len(rated_states_matched) + len(match_records(truth, by_position))

    # Which reference rows went unmatched, named well enough for someone to go
    # and look. A miss here is not automatically a detection failure: several
    # are a storm the atlas does record, at a position or hour outside the
    # matching window, and saying which storm is what makes that checkable.
    matched_truth_ids = {id(row) for row, _ in matches}
    missed = [
        {
            "storm_id": row.get("storm_id"),
            "name": row.get("name"),
            "year": row.get("year"),
            "t": row.get("t"),
            "category": row.get("category"),
            "states_affected": row.get("states_affected"),
        }
        for row in truth if id(row) not in matched_truth_ids
    ]

    per_decade = []
    decades = sorted({row["year"] // 10 * 10 for row in truth} | {row["year"] // 10 * 10 for row in predictions})
    for decade in decades:
        decade_truth = [row for row in truth if row["year"] // 10 * 10 == decade]
        decade_predictions = [row for row in predictions if row["year"] // 10 * 10 == decade]
        decade_matched = [row for row in decade_truth if id(row) in matched_truth_ids]
        per_decade.append({
            "decade": decade,
            "ground_truth_count": len(decade_truth),
            "detected_count": len(decade_predictions),
            "matched_count": len(decade_matched),
            "precision": ratio(len(decade_matched), len(decade_predictions)),
            "recall": ratio(len(decade_matched), len(decade_truth)),
        })

    return {
        "scope": {
            "start_year": start_year,
            "end_year": end_year,
            "geography": "continental U.S.",
            "minimum_category": GROUND_TRUTH_MIN_CATEGORY,
            "scope_note": "Every AOML reference row that carries a position, which is the whole published table.",
            "matching": {
                "storm_id": "exact",
                "time_window_hours": MATCH_TIME_HOURS,
                "distance_km": MATCH_DISTANCE_KM,
            },
        },
        "ground_truth": {
            "record_count": len(truth),
            "direct_landfall_count": len(truth),
        },
        "detected": {
            "record_count": len(predictions),
            "matched_count": len(matches),
            "precision": ratio(len(matches), len(predictions)),
            "recall": ratio(len(matches), len(truth)),
        },
        "per_decade": per_decade,
        "missed_reference_rows": missed,
        "corrected_reference_rows": [
            {
                "storm_id": row["storm_id"],
                "name": row["name"],
                "year": row["year"],
                "t": row["t"],
                "category": row["category"],
                "states_affected": row["states_affected"],
                **row["correction"],
            }
            for row in records if row.get("correction")
        ],
        "before_landfall_rows": [
            {
                "storm_id": row["storm_id"],
                "name": row["name"],
                "year": row["year"],
                "t": row["t"],
                "category": row["category"],
                "states_affected": row["states_affected"],
                "landfall_t": landfall["t"],
            }
            for row, landfall in before_landfall
        ],
        "inferred": {
            "candidate_count": len(inferred),
            "hurricane_strength_candidate_count": len(inferred_hurricane),
            "scoreable_candidate_count": len(by_state) + len(by_position),
            "unscoreable_candidate_count": inferred_unscoreable,
            "matched_count": inferred_matched,
            "precision": ratio(inferred_matched, len(by_state) + len(by_position)),
            "recall": ratio(len(rated_states_matched), len(ratings)),
            "unmatched_state_ratings": [
                {"year": year, "name": name, "state": state, "category": category}
                for (year, name, state), category in ratings.items()
                if (year, name, state) not in rated_states_matched
            ],
            "scope_note": (
                "Inferred hurricane landfalls in 1976-1982 are scored against the category AOML gives "
                "each state. Where the track alone reads higher the build holds the landfall to that category, which happens once (Frederic 1979). Recall is the share of those state ratings the atlas has a landfall for; "
                "AOML also rates states a hurricane reached overland, where there is no landfall to find."
            ),
        },
    }


def build_payload(raw: bytes, state_raw: bytes, generated_at: str, provenance: dict[Path, dict] | None = None) -> dict:
    provenance = provenance or {}
    text = raw.decode(ENCODING)
    source = with_provenance(source_metadata(text, raw), provenance.get(SOURCE_PATH))
    records = parse_records(text)
    reconcile_with_hurdat2(records, hurdat2_landfalls())
    state_reference = build_state_reference(state_raw, source["coverage_year_ranges"], provenance.get(STATE_SOURCE_PATH))
    return {
        "schema_version": 1,
        "generated_at_utc": generated_at,
        "source": source,
        "methodology": {
            "description": "AOML detailed continental United States hurricane impact/landfall table normalized from its published HTML.",
            "marker_notes": {
                "$": "AOML marks the record low reliability.",
                "#": "Mexico landfall first; Texas hurricane-force winds affected the United States.",
                "&": "Direct landfall; strongest winds were offshore.",
                "%": "Maximum winds affected the coast before landfall.",
                "*": "Closest approach to the United States without a center landfall.",
            },
            "direct_landfall_rule": "Rows marked * or # are retained but excluded from direct-landfall ground-truth scoring.",
            "storm_id_rule": "AL plus the two-digit storm number and four-digit calendar year, matching HURDAT2 identifiers.",
            "correction_rule": "A row whose storm number or date finds no HURDAT2 landfall inside the matching window is paired with the one HURDAT2 landfall at the same position, hour and minute, on another storm of that name and year or another date of the same storm. The row takes HURDAT2's value and `correction` keeps AOML's.",
            "before_landfall_rule": "A row marked % is left out of the ground truth when the table lists the same storm's landfall inside the matching window: the two rows describe one landfall.",
        },
        "records": records,
        "state_reference": state_reference,
        "validation": build_validation(records, state_reference),
    }


def check_payload(payload: dict) -> None:
    expected = build_payload(*load_sources(), payload.get("generated_at_utc", ""), saved_provenance(payload))
    for key in ("schema_version", "source", "methodology", "records", "state_reference", "validation"):
        if payload.get(key) != expected[key]:
            raise ValueError(f"{OUTPUT_PATH.relative_to(ROOT)} is stale in {key}; rebuild from the checked-in AOML source")
    if not payload.get("generated_at_utc"):
        raise ValueError("AOML artifact is missing generated_at_utc")


def format_metric(value, numerator: int, denominator: int) -> str:
    if value is None:
        return f"not-defined ({numerator} candidates)"
    return f"{value * 100:.1f}% ({numerator}/{denominator})"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fetch", action="store_true", help="download both AOML pages before building/checking")
    parser.add_argument("--check", action="store_true", help="verify the checked-in source and normalized JSON without writing")
    parser.add_argument("--generated-at", help="explicit UTC generation timestamp, for example 2026-08-03T00:00:00Z")
    parser.add_argument("--source-dir", type=Path, help="build from both AOML pages as a browser saved them in this folder")
    args = parser.parse_args()
    if args.source_dir and (args.fetch or args.check):
        parser.error("--source-dir builds from saved copies; it does not go with --fetch or --check")

    if args.check:
        if args.fetch:
            load_sources(fetch=True)
        payload = json.loads(OUTPUT_PATH.read_text(encoding="utf-8"))
        check_payload(payload)
        print(f"AOML source/artifact ok ({len(payload['records'])} rows, {payload['source']['revision']})")
    else:
        generated_at = normalize_generated_at(args.generated_at)
        previous = json.loads(OUTPUT_PATH.read_text(encoding="utf-8")) if OUTPUT_PATH.is_file() else None
        provenance = saved_provenance(previous)
        if args.source_dir:
            saved = read_saved_copies(args.source_dir)
            for path, copy in saved.items():
                shutil.copyfile(copy["file"], path)
                print(f"copied {copy['file'].name} (saved {copy['saved_date']}, sha256 {sha256_bytes(copy['raw'])[:12]}) to {path.relative_to(ROOT)}")
            provenance = {path: {"url": copy["url"], "saved_date": copy["saved_date"]} for path, copy in saved.items()}
        elif args.fetch:
            provenance = {}
        payload = build_payload(*load_sources(fetch=args.fetch), generated_at, provenance)
        OUTPUT_PATH.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8", newline="\n")
        validation = payload["validation"]
        detected = validation["detected"]
        inferred = validation["inferred"]
        scope = validation["scope"]
        worst = min((row for row in validation["per_decade"] if row["recall"] is not None), key=lambda row: row["recall"], default=None)
        print(
            f"AOML {scope['start_year']}-{scope['end_year']} ground-truth gate (continental, category >= 1): "
            f"precision={format_metric(detected['precision'], detected['matched_count'], detected['record_count'])}, "
            f"recall={format_metric(detected['recall'], detected['matched_count'], validation['ground_truth']['record_count'])}; "
            f"{len(validation['per_decade'])} decades"
            + (f", weakest {worst['decade']}s at {format_metric(worst['recall'], worst['matched_count'], worst['ground_truth_count'])}" if worst else "")
            + f"; {len(validation['missed_reference_rows'])} reference rows unmatched; "
            f"inferred hurricane candidates={inferred['hurricane_strength_candidate_count']} "
            f"({inferred['unscoreable_candidate_count']} AOML cannot score), "
            f"precision={format_metric(inferred['precision'], inferred['matched_count'], inferred['scoreable_candidate_count'])}",
        )
        print(f"wrote {OUTPUT_PATH.relative_to(ROOT)} ({len(payload['records'])} rows)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
