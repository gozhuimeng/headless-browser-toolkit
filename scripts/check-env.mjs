#!/usr/bin/env node
// Environment self-check: Node, Playwright, cached Chromium, CJK fonts.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  ARTIFACT_ROOT,
  SKILL_DIR,
  getBrowserCacheRoot,
  getPlaywrightInfo,
  isDirectRun,
  resolveBrowserExecutable,
  printJson,
} from './lib.mjs';

function installCommands() {
  const install = {
    cwd: SKILL_DIR,
    npm: 'npm install',
    headlessShell: 'npx playwright install chromium --only-shell',
    fullChromium: 'npx playwright install chromium',
  };
  if (process.platform === 'linux') install.deps = 'npx playwright install-deps chromium';
  return install;
}

const WIN_CJK_FONTS = [
  ['msyh.ttc', 'Microsoft YaHei'],
  ['msyhbd.ttc', 'Microsoft YaHei Bold'],
  ['msyh.ttf', 'Microsoft YaHei'],
  ['msyhl.ttc', 'Microsoft YaHei Light'],
  ['simsun.ttc', 'SimSun'],
  ['simhei.ttf', 'SimHei'],
  ['Deng.ttf', 'DengXian'],
  ['msjh.ttc', 'Microsoft JhengHei'],
  ['mingliu.ttc', 'MingLiU'],
];

export function detectCjkFonts({ platform = process.platform, env = process.env } = {}) {
  if (platform === 'win32') {
    const windir = env.WINDIR || env.SystemRoot || 'C:\\Windows';
    const fontsDir = path.join(windir, 'Fonts');
    const families = [];
    for (const [file, label] of WIN_CJK_FONTS) {
      if (fs.existsSync(path.join(fontsDir, file))) families.push(label);
    }
    const unique = [...new Set(families)].slice(0, 8);
    return { available: unique.length > 0, families: unique, source: fontsDir };
  }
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
  let total = 0;
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        try {
          total += fs.statSync(full).size;
        } catch {}
      }
    }
  }
  return Math.round(total / (1024 * 1024));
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
  const nodeSupported = nodeMajor >= 20;
  const result = {
    ok: nodeSupported,
    node: { version: process.version, supported: nodeSupported, required: '>=20' },
    platform: process.platform,
    skillDir: SKILL_DIR,
    artifactsRoot: ARTIFACT_ROOT,
  };
  if (!nodeSupported) {
    result.notes = [`Node.js 20+ is required by Playwright 1.66 (current: ${process.version}).`];
  }

  const baseInstall = installCommands();
  try {
    const pw = getPlaywrightInfo();
    result.playwright = { installed: true, version: pw.version, expected: pw.expected };
  } catch (err) {
    result.playwright = { installed: false, error: String(err && err.message ? err.message : err) };
    result.install = { ...(result.install || {}), ...baseInstall };
    result.ok = false;
  }

  const resolved = resolveBrowserExecutable();
  const cacheRoot = getBrowserCacheRoot();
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
      ...baseInstall,
      note: 'headless shell is ~291MB and enough for headless runs; full chromium is ~424MB extra.',
    };
  }

  result.fonts = detectCjkFonts();
  if (result.fonts.available === false) {
    if (process.platform === 'linux') {
      result.install = { ...(result.install || {}), fonts: 'sudo apt-get install -y fonts-noto-cjk' };
    } else {
      result.fonts = {
        ...result.fonts,
        note: 'no common CJK fonts detected; install a Chinese font for screenshot rendering',
      };
    }
  }
  if (result.playwright?.installed && result.playwright.version && result.browser?.revision && result.browser.revisionMatchesPlaywright === false) {
    result.notes = [
      ...(result.notes || []),
      `Cached Chromium revision ${result.browser.revision} differs from Playwright's pinned revision ` +
        `(headless shell ${result.playwright.expected.headlessShellRevision} / chromium ${result.playwright.expected.chromiumRevision}). ` +
        'headless-browser-toolkit passes executablePath to reuse the cached browser; if you hit incompatibilities, run the install command or pass --executable.',
    ];
  }
  printJson(result);
  if (!result.ok) process.exitCode = 1;
}

if (isDirectRun(import.meta.url)) main();
