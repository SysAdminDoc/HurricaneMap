// The /nhc/* routes are served only by cloudflare/worker.js, which relays NHC
// products a browser cannot fetch for itself: neither
// www.nhc.noaa.gov/CurrentStorms.json nor /xgtwo/*.kmz sends an
// Access-Control-Allow-Origin header, and the free relay this code used to fall
// back to now answers 401 to everyone. On GitHub Pages, on serve.py and in the
// Docker image those routes simply 404.
//
// The paths were also root-absolute, so a worker mounted under a project path
// was missed as well: the browser asked https://host/nhc/... when the route was
// at https://host/HurricaneMap/nhc/....

// Takes the canonical worker route ('/nhc/CurrentStorms.json') and resolves it
// against the document base. Outside a browser there is no base to resolve
// against, so the route is returned as the worker itself serves it.
export function nhcProxyUrl(route) {
  const path = String(route);
  const base = typeof document !== 'undefined' && document.baseURI ? document.baseURI : null;
  if (!base) return path;
  return new URL(path.replace(/^\/+/, ''), base).href;
}

// Every response the worker serves, relayed or not, carries this tag.
const PROXY_RESPONSE_TAG = 'X-HurricaneMap-CDN';

function isWorkerResponse(response) {
  return typeof response?.headers?.get === 'function' && Boolean(response.headers.get(PROXY_RESPONSE_TAG));
}

// So the data a page load already asks for says whether the relay is there, and
// nobody has to ask a /nhc/ route to find out. GitHub Pages, serve.py and the
// Docker image serve files and never send the tag. The service worker keeps
// headers with the copies it stores, so a repeat visit reads the same answer.
let relayDeclared = false;

export function noteRelayDeclaration(response) {
  relayDeclared ||= isWorkerResponse(response);
}

export function relayIsDeclared() {
  return relayDeclared;
}

// The relay passes NHC's status through verbatim, so a 404 can mean either
// "no worker here" or "the worker asked NHC and NHC said no". Treating both as
// a missing route would kill active-storm tracking for the rest of the page
// load on a real worker deployment the first time an upstream file moved.
// The tag tells them apart.
export function isMissingProxyRoute(response) {
  return response?.status === 404 && !isWorkerResponse(response);
}

// Whether this deployment has the relay, answered once per page load. The
// active-storm poll is the first thing that would touch a /nhc/ route, so it
// reports what it found and every other feed waits for that.
let settle = null;
let availability = new Promise(resolve => { settle = resolve; });

export function nhcProxyAvailable() {
  return availability;
}

export function reportNhcProxyAvailability(available) {
  settle(Boolean(available));
}

// Test seam: the discovery is a page-load-scoped fact, and a suite that drives
// several deployments in one process needs to forget the previous answer.
export function resetNhcProxyAvailability() {
  // Settle the outgoing promise first: anything already awaiting it would
  // otherwise wait on a promise nobody can resolve any more.
  settle(true);
  relayDeclared = false;
  availability = new Promise(resolve => { settle = resolve; });
}
