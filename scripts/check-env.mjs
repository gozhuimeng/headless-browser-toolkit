#!/usr/bin/env node
// Environment self-check: Node, Playwright, cached Chromium, CJK fonts.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  ARTIFACT_ROOT,
  SKILL_DIR,
  getPlaywrightInfo,
  resolveBrowserExecutable,
  printJson,
} from './lib.mjs';

const INSTALL_COMMANDS = {
  headlessShell: `cd ${SKILL_DIR} && npx playwright install chromium --only-shell`,
  fullChromium: `cd ${SKILL_DIR} && npx playwright install chromium`,
  deps: `cd ${SKILL_DIR} && npx playwright install-deps chromium`,
  fonts: 'sudo apt-get install -y fonts-noto-cjk',
  npm: `cd ${SKILL_DIR} && npm install`,
};

function detectCjkFonts() {
  try {
    const out = execFileSync('fc-list', [':lang=zh', 'family'], {
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const families = [...new Set(out.split('\n').map((l) => l.trim()).filter(Boolean))]
      .map((line) => line.split(',')[0])
      .slice(0, 8);
    return { available: families.length > 0, families };
  } catch (err) {
    if (err && err.code === 'ENOENT') return { available: null, families: [], note: 'fc-list not found' };
    return { available: null, families: [], note: 'font detection failed' };
  }
}

function dirSizeMB(dir) {
  try {
    const out = execFileSync('du', ['-sm', dir], { encoding: 'utf8', timeout: 3000 }).trim();
    return Number(out.split(/\s+/)[0]);
  } catch {
    return null;
  }
}

function main() {
  if (process.argv.includes('--help')) {
    process.stdout.write(`Usage: node scripts/check-env.mjs

Checks Node, Playwright, cached Chromium (headless shell preferred), CJK fonts,
and prints install hints as JSON. Exits 1 when Playwright or a browser is missing.
`);
    return;
  }
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  const result = {
    ok: true,
    node: { version: process.version, supported: nodeMajor >= 18 },
    platform: process.platform,
    skillDir: SKILL_DIR,
    artifactsRoot: ARTIFACT_ROOT,
  };

  try {
    const pw = getPlaywrightInfo();
    result.playwright = { installed: true, version: pw.version, expected: pw.expected };
  } catch (err) {
    result.playwright = { installed: false, error: String(err && err.message ? err.message : err) };
    result.install = { npm: INSTALL_COMMANDS.npm };
    result.ok = false;
  }

  const resolved = resolveBrowserExecutable();
  const cacheRoot = process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(process.env.HOME || '', '.cache', 'ms-playwright');
  const cacheEntries = [];
  if (fs.existsSync(cacheRoot)) {
    for (const name of fs.readdirSync(cacheRoot).sort()) {
      if (!/^(chromium|chromium_headless_shell|firefox|webkit|ffmpeg)-/.test(name)) continue;
      const dir = path.join(cacheRoot, name);
      cacheEntries.push({ name, sizeMB: dirSizeMB(dir) });
    }
  }
  result.browserCache = { root: cacheRoot, cached: cacheEntries };

  if (resolved.executablePath) {
    result.browser = {
      found: true,
      kind: resolved.kind,
      revision: resolved.revision,
      executablePath: resolved.executablePath,
      revisionMatchesPlaywright: result.playwright.installed && resolved.revision
        ? String(resolved.revision) === String(
            resolved.kind === 'headless-shell'
              ? result.playwright.expected.headlessShellRevision
              : result.playwright.expected.chromiumRevision
          )
        : null,
    };
  } else {
    result.browser = { found: false };
    result.ok = false;
    result.install = {
      ...(result.install || {}),
      headlessShell: INSTALL_COMMANDS.headlessShell,
      fullChromium: INSTALL_COMMANDS.fullChromium,
      note: 'headless shell is ~291MB and enough for headless runs; full chromium is ~424MB extra.',
    };
  }

  result.fonts = detectCjkFonts();
  if (result.fonts.available === false) {
    result.install = { ...(result.install || {}), fonts: INSTALL_COMMANDS.fonts };
  }
  if (result.playwright?.installed && result.playwright.version && result.browser?.revision && result.browser.revisionMatchesPlaywright === false) {
    result.notes = [
      `Cached Chromium revision ${result.browser.revision} differs from Playwright's pinned revision ` +
        `(headless shell ${result.playwright.expected.headlessShellRevision} / chromium ${result.playwright.expected.chromiumRevision}). ` +
        'headless-browser-toolkit passes executablePath to reuse the cached browser; if you hit incompatibilities, run the install command or pass --executable.',
    ];
  }
  printJson(result);
  if (!result.ok) process.exitCode = 1;
}

main();
