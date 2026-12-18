// Self-check for headless-browser-toolkit skill. Run: node tests/smoke.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import {
  startStaticServer,
  resolveOutDir,
  getBrowserCacheRoot,
  executableNamesForPlatform,
} from '../scripts/lib.mjs';
import { detectCjkFonts } from '../scripts/check-env.mjs';

const execFileAsync = promisify(execFile);
const skillDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scriptPath = (name) => path.join(skillDir, 'scripts', name);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hbt-smoke-'));
const artifacts = path.join(tmp, 'out');
const results = [];
let server = null;
let serverProc = null;
const initialHbtTempDirs = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('hbt-pw-')).sort();

async function runCli(name, args, options = {}) {
  const { stdout, stderr } = await execFileAsync(process.execPath, [scriptPath(name), ...args], {
    cwd: skillDir,
    timeout: 60000,
    maxBuffer: 16 * 1024 * 1024,
    ...options,
  });
  return { json: JSON.parse(stdout), stderr };
}

async function runCliFails(name, args, expectedCode, timeout = 60000, options = {}) {
  let err;
  try {
    await execFileAsync(process.execPath, [scriptPath(name), ...args], {
      cwd: skillDir,
      timeout,
      maxBuffer: 16 * 1024 * 1024,
      ...options,
    });
  } catch (e) {
    err = e;
  }
  assert.ok(err, `${name} should fail`);
  assert.equal(err.code, expectedCode, `exit code of ${name}`);
  return { json: JSON.parse(err.stdout) };
}

function listTempLaunchDirs() {
  return fs.readdirSync(os.tmpdir())
    .filter((name) => /^(hbt-pw-|playwright_chromiumdev_profile-|playwright-artifacts-)/.test(name))
    .sort();
}

async function test(name, fn) {
  const started = Date.now();
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ok   ${name} (${Date.now() - started}ms)`);
  } catch (err) {
    results.push({ name, ok: false, err });
    console.log(`  FAIL ${name}\n       ${String(err && err.stack ? err.stack : err).split('\n').join('\n       ')}`);
  }
}

const fixtureDir = path.join(tmp, 'fixtures');
fs.mkdirSync(fixtureDir, { recursive: true });

const indexHtml = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>BV Smoke</title></head>
<body style="margin:0;font-family:sans-serif">
  <button id="page-btn" style="position:fixed;left:12px;top:12px;width:100px;height:44px;z-index:1">页内按钮</button>
  <h1 id="heading" style="margin-top:80px">Smoke 页面</h1>
  <div id="spacer" style="height:1800px"></div>
  <script>
    window.__pageClicks = [];
    window.__pageBtnClicks = 0;
    document.addEventListener('click', (e) => {
      window.__pageClicks.push((e.target && e.target.id) || (e.target && e.target.tagName) || 'unknown');
    });
    document.getElementById('page-btn').addEventListener('click', () => { window.__pageBtnClicks++; });
  </script>
</body></html>
`;
fs.writeFileSync(path.join(fixtureDir, 'index.html'), indexHtml);

const probeHtml = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>BV Probe</title></head>
<body style="margin:0;font-family:sans-serif">
  <h1 id="probe-heading">Probe 页面</h1>
  <button id="probe-btn">Probe</button>
  <script>
    console.error('smoke console error');
    console.warn('smoke console warning');
    setTimeout(() => { throw new Error('smoke page error'); }, 0);
    fetch('http://127.0.0.1:1/not-there').catch(() => {});
    fetch('/definitely-missing.json').catch(() => {});
  </script>
</body></html>
`;
fs.writeFileSync(path.join(fixtureDir, 'probe.html'), probeHtml);
fs.copyFileSync(path.join(skillDir, 'templates/fixture-csp.html'), path.join(fixtureDir, 'csp.html'));

const userscript = `
(function () {
  const css = '#csp-btn, #bv-csp-target { background: rgb(1, 2, 3) !important; }' +
    '.bv-fab { position: fixed; right: 16px; bottom: 96px; z-index: 9999; width: 48px; height: 48px; border-radius: 50%; background: #1677ff; color: #fff; border: 0; font-size: 16px; }';

  function applyStyle() {
    if (typeof CSSStyleSheet !== 'undefined' && CSSStyleSheet.prototype.replaceSync) {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      document.adoptedStyleSheets = document.adoptedStyleSheets.concat([sheet]);
      window.__stylePath = 'constructable';
      return;
    }
    const probe = document.createElement('style');
    probe.textContent = '#bv-probe-probe { color: red; }';
    (document.head || document.documentElement).appendChild(probe);
    if (getComputedStyle(probe).color === 'rgb(255, 0, 0)') {
      probe.textContent = css;
      window.__stylePath = 'probe';
      return;
    }
    probe.remove();
    if (typeof GM_addStyle === 'function') {
      GM_addStyle(css);
      window.__stylePath = 'gm-addstyle';
    }
  }

  function initUI() {
    const fab = document.createElement('button');
    fab.id = 'bv-fab';
    fab.className = 'bv-fab';
    fab.textContent = 'B';
    fab.addEventListener('click', () => {
      window.__fabClicks = (window.__fabClicks || 0) + 1;
      GM_setClipboard('from-fab');
      const n = GM_getValue('bv:count', 0) + 1;
      GM_setValue('bv:count', n);
      fab.textContent = String(n);
    });
    document.body.appendChild(fab);
    GM_registerMenuCommand('复制文本', () => {
      GM_setClipboard('menu-copied');
      window.__menuInvoked = true;
    });
  }

  applyStyle();
  if (document.body) initUI();
  else document.addEventListener('DOMContentLoaded', initUI);
})();
`;
const userscriptPath = path.join(tmp, 'smoke.user.js');
fs.writeFileSync(userscriptPath, userscript);

let success = false;
try {
  await test('check-env reports playwright + cached chromium', async () => {
    const { json } = await runCli('check-env.mjs', []);
    assert.equal(json.ok, true);
    assert.equal(json.playwright.installed, true);
    assert.equal(json.browser.found, true);
    assert.match(json.browser.executablePath, /chromium/);
  });

  await test('shot.mjs: local HTML -> full-page mobile screenshot + metrics + expr', async () => {
    const out = path.join(artifacts, 'shot');
    const { json } = await runCli('shot.mjs', [
      path.join(fixtureDir, 'index.html'),
      '--viewport', 'mobile',
      '--full-page',
      '--out', out,
      '--expr', "({ h1: document.querySelector('#heading').textContent, vw: innerWidth })",
    ]);
    assert.equal(json.ok, true);
    assert.equal(json.value.h1, 'Smoke 页面');
    assert.equal(json.value.vw, 390);
    assert.equal(json.metrics.viewport.width, 390);
    assert.equal(json.metrics.viewport.height, 844);
    assert.equal(json.metrics.viewport.devicePixelRatio, 2);
    assert.equal(json.metrics.document.horizontalOverflow, false);
    assert.ok(json.metrics.document.scrollHeight > 844);
    assert.equal(json.screenshot.fullPage, true);
    assert.ok(fs.existsSync(json.screenshot.path));
    assert.ok(fs.statSync(json.screenshot.path).size > 1000);
    const sig = fs.readFileSync(json.screenshot.path).subarray(0, 8);
    assert.deepEqual([...sig], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.ok(fs.existsSync(json.summaryPath));
    assert.equal(json.browser.browserKind, 'headless-shell');
  });

  await test('shot.mjs: element JPEG screenshot', async () => {
    const out = path.join(artifacts, 'shot-el');
    const { json } = await runCli('shot.mjs', [
      path.join(fixtureDir, 'index.html'),
      '--viewport', 'mobile',
      '--selector', '#page-btn',
      '--type', 'jpeg',
      '--quality', '70',
      '--out', out,
    ]);
    assert.equal(json.ok, true);
    assert.match(json.screenshot.path, /\.jpg$/);
    assert.ok(json.screenshot.bytes > 100);
    assert.ok(json.screenshot.box.width > 0 && json.screenshot.box.height > 0);
  });

  await test('shot.mjs: --device reports effective viewportSpec', async () => {
    const out = path.join(artifacts, 'shot-device');
    const { json } = await runCli('shot.mjs', [
      path.join(fixtureDir, 'index.html'),
      '--device', 'iPhone 13',
      '--out', out,
    ]);
    assert.equal(json.ok, true);
    assert.equal(json.viewportSpec, 'device:iPhone 13');
    assert.equal(json.metrics.viewport.devicePixelRatio, 3);
  });

  server = await startStaticServer(fixtureDir, { host: '127.0.0.1', port: 0, quiet: true });

  await test('probe.mjs: collects console/page errors, failed request, HTTP 404, value', async () => {
    const out = path.join(artifacts, 'probe');
    const { json } = await runCli('probe.mjs', [
      `${server.baseUrl}/probe.html`,
      '--wait-ms', '400',
      '--expr', "({ heading: document.querySelector('#probe-heading').textContent })",
      '--screenshot',
      '--out', out,
    ]);
    assert.equal(json.ok, true);
    assert.equal(json.value.heading, 'Probe 页面');
    assert.equal(json.httpStatus, 200);
    assert.ok(json.diagnostics.consoleErrors.some((e) => e.includes('smoke console error')));
    assert.ok(json.diagnostics.consoleWarnings.some((e) => e.includes('smoke console warning')));
    assert.ok(json.diagnostics.pageErrors.some((e) => e.includes('smoke page error')));
    assert.ok(json.diagnostics.failedRequests.some((r) => r.url.includes('127.0.0.1:1/not-there')));
    assert.ok(json.diagnostics.httpErrors.some((r) => r.status === 404 && r.url.includes('/definitely-missing.json')));
    assert.ok(json.screenshot && fs.existsSync(json.screenshot.path));
    assert.ok(fs.existsSync(json.resultPath));
  });

  await test('userscript-check: GM shim, clipboard, menu, touch tap + CDP swipe', async () => {
    const out = path.join(artifacts, 'userscript');
    const { json } = await runCli('userscript-check.mjs', [
      '--script', userscriptPath,
      '--fixture', fixtureDir,
      '--page', '/index.html',
      '--viewport', 'mobile',
      '--wait-for', '#bv-fab',
      '--tap', '350,724',
      '--tap', '50,34',
      '--touch-drag', '200,650,200,250',
      '--screenshot',
      '--out', out,
      '--expr', "({ fab: window.__fabClicks, pageBtn: window.__pageBtnClicks, clicks: window.__pageClicks, scrollY: Math.round(window.scrollY), stylePath: window.__stylePath })",
    ]);
    assert.equal(json.ok, true);
    assert.equal(json.value.fab, 1);
    assert.equal(json.value.pageBtn, 1);
    assert.ok(json.value.clicks.includes('bv-fab'));
    assert.ok(json.value.clicks.includes('page-btn'));
    assert.ok(json.value.scrollY > 50, `scrollY=${json.value.scrollY}`);
    assert.equal(json.value.stylePath, 'constructable');
    assert.equal(json.gm.clipboard, 'from-fab');
    assert.equal(json.gm.store['bv:count'], 1);
    assert.deepEqual(json.gm.menu.map((m) => m.name), ['复制文本']);
    assert.equal(json.gm.styleCount, 0);
    assert.equal(json.actions.length, 3);
    assert.ok(json.actions[2].scrollAfter.y > 50);
    assert.deepEqual(json.diagnostics.pageErrors, []);
    assert.ok(json.screenshot && fs.existsSync(json.screenshot.path));
  });

  await test('userscript-check: menu command can be triggered through --expr', async () => {
    const { json } = await runCli('userscript-check.mjs', [
      '--script', userscriptPath,
      '--fixture', fixtureDir,
      '--page', '/index.html',
      '--viewport', 'mobile',
      '--wait-for', '#bv-fab',
      '--out', path.join(artifacts, 'userscript-menu'),
      '--expr', "(() => { GM_addStyle('#heading { color: rgb(9, 9, 9); }'); window.__gmMenu.find(m => m.name === '复制文本').fn(); return { invoked: window.__menuInvoked, color: getComputedStyle(document.getElementById('heading')).color }; })()",
    ]);
    assert.equal(json.ok, true);
    assert.equal(json.value.invoked, true);
    assert.equal(json.value.color, 'rgb(9, 9, 9)');
    assert.equal(json.gm.clipboard, 'menu-copied');
    assert.equal(json.gm.styleCount, 1);
  });

  await test('userscript-check: --run-at document-start', async () => {
    const { json } = await runCli('userscript-check.mjs', [
      '--script', userscriptPath,
      '--fixture', fixtureDir,
      '--page', '/index.html',
      '--viewport', 'mobile',
      '--run-at', 'document-start',
      '--wait-for', '#bv-fab',
      '--out', path.join(artifacts, 'userscript-start'),
      '--expr', "!!document.querySelector('#bv-fab')",
    ]);
    assert.equal(json.ok, true);
    assert.equal(json.value, true);
    assert.equal(json.gm.clipboard, '');
    assert.deepEqual(json.gm.menu.map((m) => m.name), ['复制文本']);
  });

  await test('userscript-check: CSP fallback shim forces GM_addStyle path', async () => {
    const out = path.join(artifacts, 'userscript-csp');
    const { json } = await runCli('userscript-check.mjs', [
      '--script', userscriptPath,
      '--fixture', fixtureDir,
      '--page', '/csp.html',
      '--viewport', 'mobile',
      '--csp-fallback',
      '--wait-for', '#bv-fab',
      '--out', out,
      '--expr', "({ path: window.__stylePath, bg: getComputedStyle(document.getElementById('csp-btn')).backgroundColor, replaceSync: typeof CSSStyleSheet.prototype.replaceSync })",
    ]);
    assert.equal(json.ok, true);
    assert.equal(json.cspFallback, true);
    assert.equal(json.value.path, 'gm-addstyle');
    assert.equal(json.value.replaceSync, 'undefined');
    assert.equal(json.value.bg, 'rgb(1, 2, 3)');
    assert.ok(json.gm.styleCount >= 1);
    assert.deepEqual(json.diagnostics.pageErrors, []);
  });

  await test('serve-artifacts: directory listing + file + Range response', async () => {
    const dir = path.join(artifacts, 'shot');
    const child = spawn(process.execPath, [
      scriptPath('serve-artifacts.mjs'), dir,
      '--port', '0', '--host', '127.0.0.1', '--quiet',
    ], { cwd: skillDir, stdio: ['ignore', 'pipe', 'pipe'] });
    serverProc = child;
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d; });
    const info = await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error('serve-artifacts startup timeout ' + stderr)), 5000);
      child.stdout.on('data', (d) => {
        buf += d;
        const idx = buf.indexOf('\n');
        if (idx !== -1) {
          clearTimeout(timer);
          try { resolve(JSON.parse(buf.slice(0, idx))); } catch (e) { reject(e); }
        }
      });
      child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`server exited ${code}: ${stderr}`)); });
    });
    assert.equal(info.ok, true);
    assert.equal(info.port > 0, true);
    assert.deepEqual(info.lanUrls, []);
    const listRes = await fetch(info.localUrl);
    assert.equal(listRes.status, 200);
    const html = await listRes.text();
    assert.ok(html.includes('shot.png'));
    assert.ok(html.includes('summary.json'));

    const fileRes = await fetch(`${info.localUrl}shot.png`);
    assert.equal(fileRes.status, 200);
    assert.equal(fileRes.headers.get('content-type'), 'image/png');
    const bytes = Buffer.from(await fileRes.arrayBuffer());
    assert.equal(bytes.length, fs.statSync(path.join(dir, 'shot.png')).size);

    const rangeRes = await fetch(`${info.localUrl}shot.png`, { headers: { Range: 'bytes=0-7' } });
    assert.equal(rangeRes.status, 206);
    assert.match(rangeRes.headers.get('content-range'), /^bytes 0-7\/\d+$/);
    const rangeBytes = Buffer.from(await rangeRes.arrayBuffer());
    assert.deepEqual([...rangeBytes], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    // Suffix range: last 4 bytes.
    const suffixRes = await fetch(`${info.localUrl}shot.png`, { headers: { Range: 'bytes=-4' } });
    assert.equal(suffixRes.status, 206);
    assert.match(suffixRes.headers.get('content-range'), new RegExp(`^bytes ${bytes.length - 4}-${bytes.length - 1}/${bytes.length}$`));
    const suffixBytes = Buffer.from(await suffixRes.arrayBuffer());
    assert.deepEqual([...suffixBytes], [...bytes.subarray(bytes.length - 4)]);

    // Open-ended range: from byte 8 to end.
    const openRes = await fetch(`${info.localUrl}shot.png`, { headers: { Range: 'bytes=8-' } });
    assert.equal(openRes.status, 206);
    assert.match(openRes.headers.get('content-range'), new RegExp(`^bytes 8-${bytes.length - 1}/${bytes.length}$`));
    const openBytes = Buffer.from(await openRes.arrayBuffer());
    assert.deepEqual([...openBytes], [...bytes.subarray(8)]);

    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
    serverProc = null;
  });

  await test('exit codes: usage error = 2, watchdog timeout = 124', async () => {
    const usage = await runCliFails('shot.mjs', [], 2);
    assert.equal(usage.json.code, 'EUSAGE');
    assert.equal(usage.json.ok, false);

    const missingExpr = await runCliFails('shot.mjs', [path.join(fixtureDir, 'index.html'), '--expr'], 2);
    assert.equal(missingExpr.json.code, 'EUSAGE');
    const missingClip = await runCliFails('shot.mjs', [path.join(fixtureDir, 'index.html'), '--clip'], 2);
    assert.equal(missingClip.json.code, 'EUSAGE');
    const zeroViewport = await runCliFails('shot.mjs', [path.join(fixtureDir, 'index.html'), '--viewport', '0x0'], 2);
    assert.equal(zeroViewport.json.code, 'EUSAGE');

    const tempBefore = listTempLaunchDirs();
    const kicked = await runCliFails('shot.mjs', [
      path.join(fixtureDir, 'index.html'),
      '--wait-ms', '5000',
      '--timeout', '1500',
      '--out', path.join(artifacts, 'timeout'),
    ], 124, 10000);
    assert.equal(kicked.json.code, 'ETIMEOUT');
    assert.equal(kicked.json.ok, false);
    assert.deepEqual(listTempLaunchDirs(), tempBefore);

    // Watchdog timeout with default artifacts must not leave empty run/Playwright temp dirs.
    const defaultRoot = path.join(os.tmpdir(), 'headless-browser-toolkit');
    const listDefault = () => (fs.existsSync(defaultRoot) ? fs.readdirSync(defaultRoot).sort() : []);
    const before = listDefault();
    const kickedDefault = await runCliFails('shot.mjs', [
      path.join(fixtureDir, 'index.html'),
      '--wait-ms', '5000',
      '--timeout', '1500',
    ], 124, 10000);
    assert.equal(kickedDefault.json.code, 'ETIMEOUT');
    assert.deepEqual(listDefault(), before);
    assert.deepEqual(listTempLaunchDirs(), tempBefore);
  });

  await test('cache isolation: empty cache fails cleanly and leaves no temp dirs', async () => {
    const emptyCache = path.join(tmp, 'empty-browsers');
    fs.mkdirSync(emptyCache, { recursive: true });
    const tempBefore = listTempLaunchDirs();
    const failed = await runCliFails('shot.mjs', [path.join(fixtureDir, 'index.html')], 1, 30000, {
      env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: emptyCache },
    });
    assert.equal(failed.json.ok, false);
    assert.equal(failed.json.code, 'EFAIL');
    assert.match(failed.json.error, /Executable doesn't exist at/);
    assert.deepEqual(fs.readdirSync(emptyCache), []);
    assert.deepEqual(listTempLaunchDirs(), tempBefore);
  });

  await test('lib: default artifacts go under os.tmpdir()/headless-browser-toolkit and can be cleaned up', async () => {
    const dir = resolveOutDir(undefined, { prefix: 'smoke' });
    try {
      assert.ok(dir.startsWith(path.join(os.tmpdir(), 'headless-browser-toolkit')));
      assert.ok(fs.existsSync(dir));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await test('lib: browser cache root is platform-aware', async () => {
    assert.equal(
      getBrowserCacheRoot({ platform: 'linux', env: {}, homedir: path.join(tmp, 'home-linux') }),
      path.join(tmp, 'home-linux', '.cache', 'ms-playwright')
    );
    assert.equal(
      getBrowserCacheRoot({ platform: 'darwin', env: {}, homedir: path.join(tmp, 'home-mac') }),
      path.join(tmp, 'home-mac', 'Library', 'Caches', 'ms-playwright')
    );
    const winLocal = path.join(tmp, 'win-local');
    const winHome = path.join(tmp, 'win-home');
    assert.equal(
      getBrowserCacheRoot({ platform: 'win32', env: { LOCALAPPDATA: winLocal }, homedir: winHome }),
      path.join(winLocal, 'ms-playwright')
    );
    assert.equal(
      getBrowserCacheRoot({ platform: 'win32', env: { USERPROFILE: winHome }, homedir: '/ignored' }),
      path.join(winHome, 'AppData', 'Local', 'ms-playwright')
    );
    assert.equal(
      getBrowserCacheRoot({ platform: 'win32', env: { PLAYWRIGHT_BROWSERS_PATH: path.join(tmp, 'custom') }, homedir: winHome }),
      path.join(tmp, 'custom')
    );
  });

  await test('artifacts: relative HBT_ARTIFACT_ROOT resolves to an absolute path', async () => {
    const { json } = await runCli('shot.mjs', [path.join(fixtureDir, 'index.html')], {
      cwd: tmp,
      env: { ...process.env, HBT_ARTIFACT_ROOT: 'rel-artifacts' },
    });
    assert.equal(json.ok, true);
    assert.ok(path.isAbsolute(json.artifactsDir));
    assert.ok(json.artifactsDir.startsWith(path.join(tmp, 'rel-artifacts') + path.sep));
    assert.ok(fs.existsSync(json.screenshot.path));
  });

  await test('lib: Windows legacy headless-shell executable name is supported', async () => {
    const win = executableNamesForPlatform('win32');
    assert.ok(win.shell.includes('chrome-headless-shell.exe'));
    assert.ok(win.shell.includes('headless_shell.exe'));
    assert.ok(win.chromium.includes('chrome.exe'));
    const linux = executableNamesForPlatform('linux');
    assert.deepEqual(linux.shell, ['chrome-headless-shell']);
  });

  await test('check-env: Windows CJK font detection branch', async () => {
    const fakeWin = path.join(tmp, 'fake-windows');
    const fontsDir = path.join(fakeWin, 'Fonts');
    fs.mkdirSync(fontsDir, { recursive: true });
    const missing = detectCjkFonts({ platform: 'win32', env: { WINDIR: fakeWin } });
    assert.equal(missing.available, false);
    fs.writeFileSync(path.join(fontsDir, 'msyh.ttc'), '');
    fs.writeFileSync(path.join(fontsDir, 'simsun.ttc'), '');
    const found = detectCjkFonts({ platform: 'win32', env: { WINDIR: fakeWin } });
    assert.equal(found.available, true);
    assert.ok(found.families.includes('Microsoft YaHei'));
    assert.ok(found.families.includes('SimSun'));
    assert.equal(found.source, fontsDir);
  });

  await test('cleanup: no hbt-pw temp roots remain after all runs', async () => {
    const after = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('hbt-pw-')).sort();
    assert.deepEqual(after, initialHbtTempDirs);
  });
  success = results.every((r) => r.ok);
} finally {
  if (serverProc) {
    serverProc.kill('SIGTERM');
    await new Promise((resolve) => serverProc.once('exit', resolve));
  }
  if (server) await server.close().catch(() => {});
  if (success) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  else console.log(`\n  artifacts kept at: ${tmp}`);
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length) {
  for (const f of failed) console.log(`- FAIL ${f.name}: ${f.err && f.err.message ? f.err.message : f.err}`);
  process.exitCode = 1;
}
