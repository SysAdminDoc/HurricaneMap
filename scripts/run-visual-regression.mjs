import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const VISUAL_SPEC = 'tests/visual-regression.spec.mjs';

export function shouldSkipVisualRegression(platform = process.platform) {
  return platform !== 'win32';
}

export function visualSkipMessage(platform = process.platform) {
  return `visual regression skipped on ${platform}: checked-in baselines are Windows/Chromium-specific; run npm run test:visual on Windows (see README.md).`;
}

// Chromium follows the Windows "Smooth edges of screen fonts" setting. With it
// off, every glyph is drawn hinted and snapped to the pixel grid, so each
// baseline fails on text alone and --update-snapshots writes baselines that no
// machine with the default setting matches.
function fontSmoothingIsOff() {
  const query = spawnSync('reg', ['query', 'HKCU\\Control Panel\\Desktop', '/v', 'FontSmoothing'], { encoding: 'utf8' });
  return /FontSmoothing\s+REG_SZ\s+0\s*$/m.test(query.stdout || '');
}

function run() {
  if (shouldSkipVisualRegression()) {
    console.log(visualSkipMessage());
    return 0;
  }
  if (fontSmoothingIsOff()) {
    console.error('visual regression cannot run: Windows font smoothing is off (HKCU\\Control Panel\\Desktop FontSmoothing = 0). '
      + 'The baselines were captured with it on, and without it Chromium draws every glyph differently, so each snapshot would fail on its text '
      + 'and --update-snapshots would write baselines no other machine matches. Turn on "Smooth edges of screen fonts" '
      + '(System Properties > Advanced > Performance > Settings) and run again.');
    return 1;
  }

  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const playwrightCli = path.join(root, 'node_modules', '@playwright', 'test', 'cli.js');
  const result = spawnSync(process.execPath, [playwrightCli, 'test', VISUAL_SPEC, '--workers=1', ...process.argv.slice(2)], {
    cwd: root,
    stdio: 'inherit',
  });
  if (result.error) {
    console.error(`visual regression could not start: ${result.error.message}`);
    return 1;
  }
  return result.status ?? 1;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  process.exitCode = run();
}
