import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hookDir = path.join(root, '.githooks');
const hook = path.join(hookDir, 'pre-push');

// Windows runs a hook whatever its mode and line endings, so the two mistakes
// that stop it running on Linux and macOS have to be looked for.
const [mode] = execFileSync('git', ['ls-files', '--stage', '--', '.githooks/pre-push'], { cwd: root, encoding: 'utf8' }).split(' ');
assert.equal(mode, '100755', 'git skips a hook that is not executable: git update-index --chmod=+x .githooks/pre-push');
assert.ok(!(await readFile(hook, 'utf8')).includes('\r'), 'a CR after #!/bin/sh stops the hook from starting');

const readme = await readFile(path.join(root, 'README.md'), 'utf8');
assert.match(readme, /^git config core\.hooksPath \.githooks$/m, 'README setup steps must turn the hook on');

// A real push between two throwaway repositories. A stub npm stands in for the
// real one, because the gates it would start take minutes and include this test.
const sandbox = await mkdtemp(path.join(tmpdir(), 'hurricanemap-pre-push-'));
try {
  const work = path.join(sandbox, 'work');
  const remote = path.join(sandbox, 'remote.git');
  const bin = path.join(sandbox, 'bin');
  const log = path.join(sandbox, 'npm.log');
  const emptyConfig = path.join(sandbox, 'gitconfig');
  await mkdir(bin);
  await writeFile(emptyConfig, '');
  await writeFile(path.join(bin, 'npm'), [
    '#!/bin/sh',
    'echo "$* GIT_DIR=${GIT_DIR-unset}" >> "$STUB_NPM_LOG"',
    'test "$2" != "$STUB_NPM_FAILS"',
    '',
  ].join('\n'), { mode: 0o755 });

  // Git's variables are dropped because this test itself runs inside the hook.
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(GIT_|PATH$)/i.test(name))),
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: emptyConfig,
    STUB_NPM_LOG: log,
  };
  const git = (args, extra = {}) => spawnSync('git', args, { cwd: work, encoding: 'utf8', env: { ...env, ...extra } });
  const setUp = (args, options) => execFileSync('git', args, { encoding: 'utf8', env, ...options });
  setUp(['init', '--quiet', '--bare', remote]);
  setUp(['init', '--quiet', work]);
  setUp(['config', 'core.hooksPath', hookDir], { cwd: work });
  setUp(['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--quiet', '--allow-empty', '-m', 'one'], { cwd: work });

  const push = async failing => {
    await writeFile(log, '');
    const result = git(['push', remote, 'HEAD:refs/heads/main'], {
      STUB_NPM_FAILS: failing,
      // Git exports this to hooks in some setups, a linked worktree among them.
      GIT_DIR: path.join(work, '.git'),
    });
    return {
      ...result,
      ran: (await readFile(log, 'utf8')).trim().split('\n').filter(Boolean),
      arrived: git(['--git-dir', remote, 'rev-parse', '--verify', '--quiet', 'refs/heads/main']).status === 0,
    };
  };
  const BUILD = 'run build GIT_DIR=unset';
  const ARIA = 'run test:aria GIT_DIR=unset';

  const redBuild = await push('build');
  assert.notEqual(redBuild.status, 0, 'a push must stop when the gates fail');
  assert.equal(redBuild.arrived, false, 'nothing may reach the remote when the gates fail');
  assert.deepEqual(redBuild.ran, [BUILD], 'the browser lane has no reason to run after the gates failed');
  assert.match(redBuild.stderr, /npm run build failed/, 'the refusal must name the command that failed');

  const redAria = await push('test:aria');
  assert.notEqual(redAria.status, 0, 'a push must stop when the accessibility snapshots fail');
  assert.equal(redAria.arrived, false, 'nothing may reach the remote when the snapshots fail');
  assert.deepEqual(redAria.ran, [BUILD, ARIA]);
  assert.match(redAria.stderr, /npm run test:aria failed/);

  const green = await push('nothing');
  assert.equal(green.status, 0, `a push from a green tree must go through: ${green.stderr}`);
  assert.equal(green.arrived, true);
  assert.deepEqual(green.ran, [BUILD, ARIA], 'a green push must have run both, without the variables git gives a hook');
} finally {
  await rm(sandbox, { recursive: true, force: true });
}

console.log('pre-push hook ok (red gates and red snapshots each stop a push, a green tree goes through)');
