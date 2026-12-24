// Every host the browser is allowed to contact is disclosed.
//
// The Content Security Policy is the ceiling on what the app can reach, so it
// is the list to check against. About renders src/contacted-hosts.js and the
// README repeats it; a host added to a policy without being added there would
// leave both of them quietly wrong.
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { MAIN_CONTENT_SECURITY_POLICY } from '../cloudflare/worker.js';
import { contactedHostsMarkup } from '../src/about-ui.js';
import { CONTACTED_HOSTS } from '../src/contacted-hosts.js';
import { setLocale } from '../src/i18n.js';
import en from '../src/locales/en.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Sources that name no other host. Anything else has to be a disclosed one, so
// a bare `https:` or `*` fails here rather than passing as a host nobody knows.
const LOCAL_SOURCE = /^(?:'[^']*'|data:|blob:)$/;

/** Every remote source in every directive of a policy, scheme and port removed. */
export function policyHosts(policy) {
  const sources = policy.split(';').flatMap(directive => directive.trim().split(/\s+/).slice(1));
  return [...new Set(sources.filter(source => source && !LOCAL_SOURCE.test(source))
    .map(source => source.replace(/^[a-z]+:\/\//, '').replace(/[:/].*$/, '') || source))];
}

/** The README's table row for one entry, in the words About uses. */
export function readmeRow({ id, hosts, operator, sent }) {
  const names = hosts.map(host => `\`${host}\``).join(', ');
  return `| ${names} (${operator}) | ${en[`hosts.when.${id}`]} | ${en[`hosts.sent.${sent}`]} |`;
}

export function findHostProblems({ policies, entries, readme }) {
  const listed = new Set(entries.flatMap(entry => entry.hosts));
  const allowed = new Set();
  const problems = [];
  for (const [file, policy] of policies) {
    for (const host of policyHosts(policy)) {
      allowed.add(host);
      if (!listed.has(host)) problems.push(`${file}: the security policy allows ${host}, which src/contacted-hosts.js doesn't list`);
    }
  }
  for (const host of listed) {
    if (!allowed.has(host)) problems.push(`src/contacted-hosts.js lists ${host}, which no security policy allows`);
  }
  const privacy = readme.split(/^## Privacy$/m)[1]?.split(/^## /m)[0] ?? '';
  for (const entry of entries) {
    if (!privacy.includes(readmeRow(entry))) problems.push(`README.md: the Privacy section needs this row:\n  ${readmeRow(entry)}`);
  }
  return problems;
}

// The gate has to see each kind of drift, on a policy it can't have been tuned to.
const sample = { id: 'osm', hosts: ['maps.example'], operator: 'Example', sent: 'nothing' };
const sampleReadme = `## Privacy\n\n${readmeRow(sample)}\n\n## Next\n`;
const drift = (policy, entries = [sample], readme = sampleReadme) =>
  findHostProblems({ policies: [['page.html', policy]], entries, readme }).length;
assert.equal(drift("default-src 'self'; img-src 'self' data: https://maps.example;"), 0);
assert.equal(drift("img-src https://maps.example; connect-src https://new.example:8443/path"), 1, 'a new host in any directive');
assert.equal(drift('img-src https://maps.example; script-src https:'), 1, 'a source that allows every host');
assert.equal(drift('img-src https://maps.example https://*.maps.example'), 1, 'a wildcard is its own entry');
assert.equal(drift("default-src 'self'"), 1, 'a listed host nothing allows');
assert.equal(drift('img-src https://maps.example', [sample], '## Privacy\n\n## Next\n'), 1, 'a host the README leaves out');
assert.equal(drift('img-src https://maps.example', [sample], `## Other\n${readmeRow(sample)}\n`), 1, 'a row outside the Privacy section');

// About shows the list as a real table in every language, each cell translated.
globalThis.document ??= { documentElement: {}, dispatchEvent() {} };
const bodies = new Set();
for (const locale of ['en', 'es', 'ht']) {
  await setLocale(locale);
  const markup = contactedHostsMarkup();
  for (const host of CONTACTED_HOSTS.flatMap(entry => entry.hosts)) {
    assert(markup.includes(`<code>${host}</code>`), `${locale}: About leaves out ${host}`);
  }
  assert.equal(markup.match(/<th scope="row">/g).length, CONTACTED_HOSTS.length, `${locale}: one row header per entry`);
  assert.equal(markup.match(/<th scope="col">/g).length, 3, `${locale}: every column has a header`);
  assert.doesNotMatch(markup, /(?:about\.hosts|hosts\.(?:when|sent)\.)/, `${locale}: a string is missing and its key shows instead`);
  assert.match(markup, /tabindex="0" role="region" aria-labelledby="contacted-hosts-title"/, 'a table that scrolls sideways has to be reachable by keyboard');
  bodies.add(markup);
}
assert.equal(bodies.size, 3, 'the hosts table reads the same in two languages');

const policies = [['cloudflare/worker.js', MAIN_CONTENT_SECURITY_POLICY]];
for (const directory of ['.', 'docs']) {
  for (const file of (await readdir(path.join(root, directory))).filter(name => name.endsWith('.html'))) {
    const page = await readFile(path.join(root, directory, file), 'utf8');
    const policy = /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]*)"/i.exec(page)?.[1];
    if (policy) policies.push([path.posix.join(directory, file), policy]);
  }
}
const server = await readFile(path.join(root, 'serve.py'), 'utf8');
const served = /^CONTENT_SECURITY_POLICY = \(([\s\S]*?)^\)/m.exec(server)?.[1];
assert(served, 'serve.py no longer states its policy where this gate reads it');
policies.push(['serve.py', [...served.matchAll(/"([^"]*)"/g)].map(match => match[1]).join('')]);
for (const file of ['index.html', 'globe.html']) {
  assert(policies.some(([name]) => name === file), `${file} has no Content Security Policy to check`);
}

const problems = findHostProblems({ policies, entries: CONTACTED_HOSTS, readme: await readFile(path.join(root, 'README.md'), 'utf8') });
if (problems.length) {
  for (const problem of problems) console.error(`contacted hosts: ${problem}`);
  process.exit(1);
}
console.log(`contacted hosts ok (${CONTACTED_HOSTS.flatMap(entry => entry.hosts).length} hosts across ${policies.length} policies, all in About and the README)`);
