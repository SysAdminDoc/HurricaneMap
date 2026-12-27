"""The radar scraper retries rate limits and server errors instead of recording gaps.

Runs scrape_radar's fetch path against a local stub server: a 429 with
Retry-After is waited out by every worker, only a 404 is a missing frame, and a
run whose retries run out exits non-zero naming the rate limit.
"""

import json
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import scrape_radar

PNG = b"\x89PNG\r\n\x1a\n" + b"\0" * 300
arrivals = {}
lock = threading.Lock()


class Stub(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def answer(self, body):
        name = self.path.rsplit("/", 1)[-1]
        with lock:
            seen = arrivals.setdefault(name, [])
            seen.append(time.monotonic())
            count = len(seen)
        if name == "retry-after.png" and count == 1:
            self.send_response(429)
            self.send_header("Retry-After", "3")
            self.end_headers()
            return
        if name.startswith("limited") or (name.endswith(".png") and name.startswith("n0r_")):
            self.send_response(429)
            self.end_headers()
            return
        if name == "down.png":
            self.send_response(503)
            self.end_headers()
            return
        if name == "missing.png":
            self.send_response(404)
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Type", "image/png")
        self.send_header("Content-Length", str(len(PNG)))
        self.end_headers()
        if body:
            self.wfile.write(PNG)

    def do_GET(self):
        self.answer(True)

    def do_HEAD(self):
        self.answer(False)


server = ThreadingHTTPServer(("127.0.0.1", 0), Stub)
threading.Thread(target=server.serve_forever, daemon=True).start()
base = f"http://127.0.0.1:{server.server_address[1]}"

# A 429 with Retry-After: 3 holds its own retry and a second worker's request.
results = {}
first = threading.Thread(target=lambda: results.setdefault("a", scrape_radar.fetch(f"{base}/retry-after.png")))
first.start()
while "retry-after.png" not in arrivals:
    time.sleep(0.01)
limited_at = arrivals["retry-after.png"][0]
time.sleep(0.2)
second = threading.Thread(target=lambda: results.setdefault("b", scrape_radar.fetch(f"{base}/other.png")))
second.start()
first.join()
second.join()
assert results["a"] == PNG and results["b"] == PNG, "both requests got the frame"
assert arrivals["retry-after.png"][1] - limited_at >= 2.9, "the retry honoured Retry-After"
assert arrivals["other.png"][0] - limited_at >= 2.9, "the other worker waited out the same pause"

# Only a 404 is missing: no file written, no exception.
with tempfile.TemporaryDirectory() as tmp:
    dest = Path(tmp) / "frame.png"
    assert scrape_radar.download(f"{base}/missing.png", dest) is False and not dest.exists()
assert scrape_radar.head_ok(f"{base}/missing.png") is False

# A persistent 429 without Retry-After waits at least 2 s, then stops and says so.
scrape_radar.MAX_RETRIES = 1
started = time.monotonic()
try:
    scrape_radar.fetch(f"{base}/limited.png")
    raise AssertionError("a persistent 429 must stop the fetch")
except scrape_radar.FetchStopped as err:
    assert "429 (rate limited)" in str(err), err
assert time.monotonic() - started >= 1.95, "the back-off is never shorter than 2 s"
try:
    scrape_radar.fetch(f"{base}/down.png")
    raise AssertionError("a persistent 503 must stop the fetch")
except scrape_radar.FetchStopped as err:
    assert "HTTP 503" in str(err), err

# A whole run that hits the limit exits 1, names it, and records no gap.
scrape_radar.MAX_RETRIES = 0
with tempfile.TemporaryDirectory() as tmp:
    tmp = Path(tmp)
    storms = tmp / "storms.json"
    storms.write_text(json.dumps([{
        "id": "AL122005", "name": "KATRINA", "year": 2005, "landfall_max_category": 3,
        "us_landfalls": [{"lat": 29.3, "lon": -89.6, "t": "2005-08-29T11:10:00Z"}], "track": [],
    }]))
    scrape_radar.STORMS = storms
    scrape_radar.RADAR_DIR = tmp / "radar"
    scrape_radar.MANIFEST = tmp / "radar" / "manifest.json"
    scrape_radar.IEM_ARCHIVE_ROOT = base
    sys.argv = ["scrape_radar.py", "--landfalls-only", "--concurrency", "2"]
    try:
        scrape_radar.main()
        raise AssertionError("the run must exit non-zero")
    except SystemExit as stop:
        assert stop.code == 1, stop.code
    assert json.loads(scrape_radar.MANIFEST.read_text()) == {}, "nothing recorded for the rate-limited frame"

server.shutdown()
print("radar scraper ok (Retry-After honoured by every worker, 2 s floor, 404 is the only gap, rate limit stops the run)")
