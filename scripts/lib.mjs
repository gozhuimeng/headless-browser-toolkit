// Shared helpers for headless-browser-toolkit scripts and project-specific tests.
// Pure Node ESM; no side effects on import.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, devices } from 'playwright';

export { chromium, devices };

/** Resolve a Playwright symbol from the skill's own node_modules (for project tests). */
export async function loadPlaywright() {
  return import('playwright');
}

export const SKILL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ARTIFACT_ROOT = path.resolve(
  process.env.HBT_ARTIFACT_ROOT || path.join(os.tmpdir(), 'headless-browser-toolkit')
);

// Default artifact directories created automatically (not via explicit --out);
// cleaned up on failure and before watchdog exit if still empty.
const autoCreatedDirs = new Set();
// Isolated Playwright temp roots and live browsers, for cleanup on timeout/launch failure.
const playwrightTempRoots = new Set();
const activeBrowsers = new Set();
let watchdogTriggered = false;

export function isWatchdogTriggered() {
  return watchdogTriggered;
}

function tryRemoveTempRoot(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  } catch {}
  if (fs.existsSync(dir)) {
    try {
      fs.rmdirSync(dir);
    } catch {}
  }
  if (!fs.existsSync(dir)) {
    playwrightTempRoots.delete(dir);
    return true;
  }
  return false;
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Retry deleting a Playwright temp root until handles are released.
 * On Windows, Chromium can hold the root directory briefly after browser.close();
 * keep the root tracked until it is actually gone so a later cleanup pass can retry.
 */
async function cleanupTempRoot(dir, maxMs = 2000) {
  const deadline = Date.now() + maxMs;
  for (;;) {
    if (!fs.existsSync(dir)) {
      playwrightTempRoots.delete(dir);
      return true;
    }
    if (tryRemoveTempRoot(dir)) return true;
    if (Date.now() >= deadline) return false;
    await delay(100);
  }
}

async function cleanupAllTempRoots(maxMs = 1000) {
  const deadline = Date.now() + maxMs;
  while (playwrightTempRoots.size) {
    for (const dir of [...playwrightTempRoots]) tryRemoveTempRoot(dir);
    if (!playwrightTempRoots.size || Date.now() >= deadline) break;
    await delay(100);
  }
}

function cleanupAllTempRootsSync() {
  for (const dir of [...playwrightTempRoots]) tryRemoveTempRoot(dir);
}

process.once('exit', cleanupAllTempRootsSync);

let launchEnvTail = Promise.resolve();

/**
 * Run a callback with TMPDIR/TMP/TEMP pointing at tempRoot, serialized so
 * concurrent launches cannot race on process.env. Used only around
 * chromium.launch() (Playwright creates its temp profile/artifacts dirs there).
 */
function withIsolatedTempEnv(tempRoot, fn) {
  const run = launchEnvTail.then(async () => {
    const keys = ['TMPDIR', 'TMP', 'TEMP'];
    const saved = {};
    for (const key of keys) saved[key] = process.env[key];
    for (const key of keys) process.env[key] = tempRoot;
    try {
      return await fn();
    } finally {
      for (const key of keys) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    }
  });
  launchEnvTail = run.then(() => {}, () => {});
  return run;
}

export const VIEWPORT_PRESETS = {
  mobile: {
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: true,
  },
  tablet: {
    viewport: { width: 820, height: 1180 },
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: true,
  },
  desktop: {
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
    hasTouch: false,
    isMobile: false,
  },
};

const CONTEXT_DEFAULTS = {
  locale: 'zh-CN',
  timezoneId: 'Asia/Shanghai',
  colorScheme: 'light',
};

export class UsageError extends Error {}

// ---------------------------------------------------------------------------
// CLI helpers
// ---------------------------------------------------------------------------

/**
 * Parse `--key value`, `--key=value`, `--flag` arguments.
 * @param {string[]} argv
 * @param {{ booleans?: string[], aliases?: Record<string,string> }} options
 */
export function parseCliArgs(argv, { booleans = [], aliases = {} } = {}) {
  const boolSet = new Set(booleans);
  const positional = [];
  const flags = {};
  const entries = [];
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (!token.startsWith('--') || token === '--') {
      positional.push(token);
      continue;
    }
    let key = token.slice(2);
    let value;
    const eq = key.indexOf('=');
    if (eq !== -1) {
      value = key.slice(eq + 1);
      key = key.slice(0, eq);
    }
    key = aliases[key] || key;
    if (value === undefined) {
      if (boolSet.has(key)) {
        value = true;
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        value = argv[++i];
      } else {
        value = true;
      }
    }
    entries.push({ key, value });
    if (Object.prototype.hasOwnProperty.call(flags, key)) {
      if (Array.isArray(flags[key])) flags[key].push(value);
      else flags[key] = [flags[key], value];
    } else {
      flags[key] = value;
    }
  }
  return { positional, flags, entries };
}

export function flagValue(flags, key, fallback) {
  const v = flags[key];
  if (v === undefined) return fallback;
  return Array.isArray(v) ? v[v.length - 1] : v;
}

export function flagList(flags, key) {
  const v = flags[key];
  if (v === undefined) return [];
  return Array.isArray(v) ? v : [v];
}

export function flagInt(flags, key, fallback) {
  const v = flagValue(flags, key, undefined);
  if (v === undefined || v === '') return fallback;
  if (v === true) throw new UsageError(`--${key} expects a number`);
  const n = Number(v);
  if (!Number.isFinite(n)) throw new UsageError(`--${key} expects a number, got: ${v}`);
  return Math.trunc(n);
}

export function printJson(obj) {
  process.stdout.write(JSON.stringify(obj, null, 2) + '\n');
}

export function installWatchdog(ms, label = 'command') {
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    for (const dir of autoCreatedDirs) {
      try {
        fs.rmdirSync(dir);
      } catch {}
    }
    cleanupAllTempRootsSync();
    process.stdout.write(
      JSON.stringify({ ok: false, error: `${label} timed out after ${ms}ms`, code: 'ETIMEOUT' }) + '\n'
    );
    process.exit(124);
  };
  const timer = setTimeout(() => {
    watchdogTriggered = true;
    // Close live browsers so Chromium releases locked profile files on Windows,
    // retry temp-root deletion until handles are released, then exit.
    // A hard deadline guarantees exit even if close/cleanup hangs.
    const hardTimer = setTimeout(finish, 3500);
    const browsers = [...activeBrowsers];
    Promise.all(
      browsers.map(async (browser) => {
        try {
          await Promise.race([
            browser.close().catch(() => {}),
            new Promise((resolve) => {
              const t = setTimeout(resolve, 2500);
              t.unref?.();
            }),
          ]);
        } catch {}
      })
    )
      .then(() => cleanupAllTempRoots(1000))
      .catch(() => {})
      .finally(() => {
        clearTimeout(hardTimer);
        finish();
      });
  }, ms);
  timer.unref();
  return () => clearTimeout(timer);
}

export function errorMessage(err) {
  return err && err.message ? err.message : String(err);
}

/** True when the module at metaUrl was executed directly as the CLI entrypoint. */
export function isDirectRun(metaUrl) {
  if (!process.argv[1]) return false;
  const canonical = (p) => {
    let resolved = path.resolve(p);
    try {
      resolved = fs.realpathSync(resolved);
    } catch {}
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  try {
    return canonical(fileURLToPath(metaUrl)) === canonical(process.argv[1]);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Target / output paths
// ---------------------------------------------------------------------------

export function resolveTarget(input) {
  if (!input || input === true) throw new UsageError('Missing target URL or local file path');
  if (/^(https?|file|data|about):/i.test(input)) return input;
  const abs = path.resolve(input);
  if (fs.existsSync(abs)) return pathToFileURL(abs).href;
  throw new UsageError(`Target is neither a URL (http/https/file/data) nor an existing file: ${input}`);
}

export function resolveOutDir(out, { prefix = 'run' } = {}) {
  if (out && out !== true) {
    const dir = path.resolve(String(out));
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.resolve(ARTIFACT_ROOT, `${prefix}-${stamp}-${process.pid}`);
  fs.mkdirSync(dir, { recursive: true });
  autoCreatedDirs.add(dir);
  return dir;
}

export function writeJsonFile(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
  return file;
}

/**
 * Keep stdout summaries small: large evaluation results are written to a file
 * inside outDir and only a prefix is returned inline.
 */
export function packValue(value, outDir, { maxChars = 8000, fileName = 'value.json' } = {}) {
  let json;
  try {
    json = JSON.stringify(value);
  } catch (err) {
    return { truncated: true, valuePreview: `<unserializable: ${errorMessage(err)}>` };
  }
  if (json === undefined) return { value: null };
  if (json.length <= maxChars) {
    return { value: JSON.parse(json) };
  }
  const file = writeJsonFile(path.join(outDir, fileName), value);
  return {
    truncated: true,
    valuePreview: json.slice(0, maxChars),
    valueFile: file,
    valueChars: json.length,
  };
}

// ---------------------------------------------------------------------------
// Playwright / browser discovery
// ---------------------------------------------------------------------------

export function getPlaywrightInfo() {
  const require = createRequire(import.meta.url);
  const pwPkg = JSON.parse(fs.readFileSync(require.resolve('playwright/package.json'), 'utf8'));
  const coreDir = path.dirname(require.resolve('playwright-core/package.json'));
  const browsersJson = JSON.parse(fs.readFileSync(path.join(coreDir, 'browsers.json'), 'utf8'));
  const chromiumEntry = browsersJson.browsers.find((b) => b.name === 'chromium');
  const shellEntry = browsersJson.browsers.find((b) => b.name === 'chromium-headless-shell');
  return {
    version: pwPkg.version,
    expected: {
      chromiumRevision: chromiumEntry?.revision ?? null,
      chromiumVersion: chromiumEntry?.browserVersion ?? null,
      headlessShellRevision: shellEntry?.revision ?? null,
      headlessShellVersion: shellEntry?.browserVersion ?? null,
    },
  };
}

/**
 * Playwright's per-user browser cache directory for this platform.
 * - Windows: %LOCALAPPDATA%\ms-playwright (usually %USERPROFILE%\AppData\Local\ms-playwright)
 * - macOS:   ~/Library/Caches/ms-playwright
 * - Linux:   ~/.cache/ms-playwright
 * PLAYWRIGHT_BROWSERS_PATH overrides all platforms.
 */
export function getBrowserCacheRoot({
  platform = process.platform,
  env = process.env,
  homedir = os.homedir(),
} = {}) {
  if (env.PLAYWRIGHT_BROWSERS_PATH) return env.PLAYWRIGHT_BROWSERS_PATH;
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || path.join(env.USERPROFILE || homedir, 'AppData', 'Local');
    return path.join(localAppData, 'ms-playwright');
  }
  if (platform === 'darwin') {
    return path.join(homedir, 'Library', 'Caches', 'ms-playwright');
  }
  return path.join(homedir, '.cache', 'ms-playwright');
}

function browserCacheRoots() {
  return [getBrowserCacheRoot()];
}

function findFileInDir(dir, baseNames, maxDepth = 3) {
  let queue = [{ dir, depth: 0 }];
  while (queue.length) {
    const { dir: current, depth } = queue.shift();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isFile() && baseNames.includes(entry.name)) return full;
      if (entry.isDirectory() && depth < maxDepth) queue.push({ dir: full, depth: depth + 1 });
    }
  }
  return null;
}

export function executableNamesForPlatform(platform = process.platform) {
  const isWin = platform === 'win32';
  return {
    // Older Playwright Windows builds used headless_shell.exe under chrome-win\.
    shell: isWin ? ['chrome-headless-shell.exe', 'headless_shell.exe'] : ['chrome-headless-shell'],
    chromium: isWin ? ['chrome.exe', 'chromium.exe'] : ['chrome', 'chromium'],
  };
}

/**
 * Locate an already-downloaded Chromium in the user cache.
 * Prefers headless shell, then full Chromium, newest revision first.
 * Returns executablePath: undefined when none is found (Playwright default applies).
 */
export function resolveBrowserExecutable({ executable } = {}) {
  const explicit = executable || process.env.HBT_EXECUTABLE;
  if (explicit && explicit !== true) {
    const abs = path.resolve(String(explicit));
    if (!fs.existsSync(abs)) throw new Error(`Browser executable not found: ${abs}`);
    return { executablePath: abs, kind: 'explicit', revision: null, source: 'explicit' };
  }

  const names = executableNamesForPlatform(process.platform);
  const found = [];
  for (const root of browserCacheRoots()) {
    if (!fs.existsSync(root)) continue;
    let entries;
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const m = /^(chromium_headless_shell|chromium)-(\d+)$/.exec(entry.name);
      if (!m) continue;
      const kind = m[1] === 'chromium_headless_shell' ? 'headless-shell' : 'chromium';
      const revision = m[2];
      const dir = path.join(root, entry.name);
      const file = findFileInDir(dir, kind === 'headless-shell' ? names.shell : names.chromium);
      if (file) found.push({ executablePath: file, kind, revision, source: root, cacheDir: dir });
    }
  }
  if (found.length) {
    found.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'headless-shell' ? -1 : 1;
      return Number(b.revision) - Number(a.revision);
    });
    return found[0];
  }
  return { executablePath: undefined, kind: 'playwright-default', revision: null, source: null };
}

export async function launchBrowser({ executable, headless = true, args } = {}) {
  const pwInfo = getPlaywrightInfo();
  const resolved = resolveBrowserExecutable({ executable });
  const launchOptions = { headless };
  if (resolved.executablePath) launchOptions.executablePath = resolved.executablePath;
  if (args && args.length) launchOptions.args = args;

  // Keep Playwright's temporary profile/artifacts dirs inside a root we own,
  // so they can be removed on launch failure and watchdog timeout.
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hbt-pw-'));
  playwrightTempRoots.add(tempRoot);

  let browser;
  try {
    browser = await withIsolatedTempEnv(tempRoot, () => chromium.launch(launchOptions));
  } catch (err) {
    await cleanupTempRoot(tempRoot, 1000);
    const msg = errorMessage(err);
    const cacheHint = getBrowserCacheRoot();
    const hint =
      `Failed to launch Chromium: ${msg}\n` +
      `Hint: run "cd ${SKILL_DIR} && npx playwright install chromium --only-shell" ` +
      `(downloads ~291MB into ${cacheHint}), or pass --executable <path>.`;
    const wrapped = new Error(hint);
    wrapped.cause = err;
    throw wrapped;
  }

  const originalClose = browser.close.bind(browser);
  let cleanupPromise = null;
  const cleanup = () => {
    if (!cleanupPromise) {
      activeBrowsers.delete(browser);
      cleanupPromise = cleanupTempRoot(tempRoot, 2000);
    }
    return cleanupPromise;
  };
  browser.close = async (...closeArgs) => {
    try {
      return await originalClose(...closeArgs);
    } finally {
      await cleanup();
    }
  };
  activeBrowsers.add(browser);

  const expectedRev = resolved.kind === 'headless-shell'
    ? pwInfo.expected.headlessShellRevision
    : pwInfo.expected.chromiumRevision;
  const browserInfo = {
    playwrightVersion: pwInfo.version,
    expectedChromiumRevision: expectedRev,
    executablePath: resolved.executablePath || '(playwright default)',
    browserKind: resolved.kind,
    browserCacheRoot: getBrowserCacheRoot(),
    browserRevision: resolved.revision,
    revisionMatchesPlaywright: resolved.revision ? String(resolved.revision) === String(expectedRev) : null,
  };
  return { browser, browserInfo };
}

// ---------------------------------------------------------------------------
// Context / page creation
// ---------------------------------------------------------------------------

export function resolveViewport(spec, { width, height, touch, deviceScaleFactor, device } = {}) {
  let opts;
  if (device && device !== true) {
    const descriptor = devices[device];
    if (!descriptor) {
      const sample = Object.keys(devices).slice(0, 8).join(', ');
      throw new UsageError(`Unknown device "${device}". Examples: ${sample} ...`);
    }
    opts = { ...descriptor };
    delete opts.defaultBrowserType;
  } else {
    const key = spec && spec !== true ? String(spec).toLowerCase() : 'desktop';
    if (VIEWPORT_PRESETS[key]) {
      opts = structuredClone(VIEWPORT_PRESETS[key]);
    } else {
      const m = /^(\d+)x(\d+)$/i.exec(key);
      if (!m) throw new UsageError(`Invalid viewport "${spec}". Use mobile|tablet|desktop, WxH (e.g. 390x844), or --device "<name>".`);
      const w = Number(m[1]);
      const h = Number(m[2]);
      if (w <= 0 || h <= 0) {
        throw new UsageError(`Invalid viewport "${spec}": width and height must be positive integers.`);
      }
      opts = { viewport: { width: w, height: h }, deviceScaleFactor: 1, hasTouch: false, isMobile: false };
    }
  }
  if (width !== undefined && width !== null) {
    if (!Number.isInteger(width) || width <= 0) throw new UsageError('--width must be a positive integer');
    opts.viewport = { ...opts.viewport, width };
  }
  if (height !== undefined && height !== null) {
    if (!Number.isInteger(height) || height <= 0) throw new UsageError('--height must be a positive integer');
    opts.viewport = { ...opts.viewport, height };
  }
  if (deviceScaleFactor !== undefined && deviceScaleFactor !== null) opts.deviceScaleFactor = deviceScaleFactor;
  if (touch) {
    opts.hasTouch = true;
    if (opts.isMobile === undefined) opts.isMobile = true;
    if (opts.deviceScaleFactor === undefined) opts.deviceScaleFactor = 2;
  }
  return opts;
}

export function buildContextOptions(opts = {}) {
  const {
    viewport = 'desktop',
    width,
    height,
    touch,
    deviceScaleFactor,
    device,
    locale,
    timezoneId,
    colorScheme,
    storageState,
    permissions,
    userAgent,
    recordVideo,
    extraHTTPHeaders,
    ignoreHTTPSErrors,
    bypassCSP,
    javaScriptEnabled,
    acceptDownloads,
  } = opts;
  const vp = resolveViewport(viewport, { width, height, touch, deviceScaleFactor, device });
  const contextOptions = { ...CONTEXT_DEFAULTS, ...vp };
  if (locale) contextOptions.locale = locale;
  if (timezoneId) contextOptions.timezoneId = timezoneId;
  if (colorScheme) contextOptions.colorScheme = colorScheme;
  if (storageState) {
    const abs = path.resolve(String(storageState));
    if (!fs.existsSync(abs)) throw new UsageError(`storageState file not found: ${abs}`);
    contextOptions.storageState = abs;
  }
  if (permissions) contextOptions.permissions = permissions;
  if (userAgent) contextOptions.userAgent = userAgent;
  if (recordVideo) contextOptions.recordVideo = recordVideo;
  if (extraHTTPHeaders) contextOptions.extraHTTPHeaders = extraHTTPHeaders;
  if (ignoreHTTPSErrors !== undefined) contextOptions.ignoreHTTPSErrors = ignoreHTTPSErrors;
  if (bypassCSP !== undefined) contextOptions.bypassCSP = bypassCSP;
  if (javaScriptEnabled !== undefined) contextOptions.javaScriptEnabled = javaScriptEnabled;
  if (acceptDownloads !== undefined) contextOptions.acceptDownloads = acceptDownloads;
  return contextOptions;
}

export async function createPage(browser, options = {}) {
  const { actionTimeout = 5000, navigationTimeout = 15000, initScripts = [] } = options;
  const contextOptions = buildContextOptions(options);
  const context = await browser.newContext(contextOptions);
  for (const script of initScripts) {
    await context.addInitScript(script);
  }
  const page = await context.newPage();
  page.setDefaultTimeout(actionTimeout);
  page.setDefaultNavigationTimeout(navigationTimeout);
  return { context, page };
}

// ---------------------------------------------------------------------------
// Diagnostics & waits
// ---------------------------------------------------------------------------

export function attachDiagnostics(page, { consoleMode = 'errors', maxEntries = 50 } = {}) {
  // consoleMode: 'errors' (errors+warnings) | 'all' | 'errors-only' | 'none'
  const state = {
    pageErrors: [],
    consoleErrors: [],
    consoleWarnings: [],
    consoleLogs: [],
    failedRequests: [],
    httpErrors: [],
    totals: { pageErrors: 0, consoleErrors: 0, consoleWarnings: 0, consoleLogs: 0, failedRequests: 0, httpErrors: 0 },
    truncated: false,
  };
  const push = (key, value) => {
    state.totals[key]++;
    if (state[key].length < maxEntries) state[key].push(value);
    else state.truncated = true;
  };

  const onPageError = (err) => push('pageErrors', err && err.message ? err.message : String(err));
  const onConsole = (msg) => {
    const type = msg.type();
    if (type === 'error') push('consoleErrors', msg.text());
    else if (type === 'warning') {
      if (consoleMode === 'errors' || consoleMode === 'all') push('consoleWarnings', msg.text());
    } else if (consoleMode === 'all') {
      push('consoleLogs', `[${type}] ${msg.text()}`);
    }
  };
  const onRequestFailed = (request) => {
    const failure = request.failure();
    push('failedRequests', {
      method: request.method(),
      url: request.url(),
      error: failure ? failure.errorText : 'failed',
    });
  };
  const onResponse = (response) => {
    if (response.status() >= 400) {
      const req = response.request();
      push('httpErrors', { method: req.method(), status: response.status(), url: response.url() });
    }
  };

  if (consoleMode !== 'none') {
    page.on('pageerror', onPageError);
    page.on('console', onConsole);
    page.on('requestfailed', onRequestFailed);
    page.on('response', onResponse);
  }

  return {
    state,
    snapshot() {
      return {
        pageErrors: state.pageErrors,
        consoleErrors: state.consoleErrors,
        consoleWarnings: state.consoleWarnings,
        ...(consoleMode === 'all' ? { consoleLogs: state.consoleLogs } : {}),
        failedRequests: state.failedRequests,
        httpErrors: state.httpErrors,
        totals: { ...state.totals },
        truncated: state.truncated,
      };
    },
    dispose() {
      page.off('pageerror', onPageError);
      page.off('console', onConsole);
      page.off('requestfailed', onRequestFailed);
      page.off('response', onResponse);
    },
  };
}

export async function navigate(page, target, { waitUntil = 'load', timeout = 15000 } = {}) {
  const url = resolveTarget(target);
  const response = await page.goto(url, { waitUntil, timeout });
  return { requestedUrl: url, response };
}

export function parseWaitOptions(flags, { actionTimeout = 5000 } = {}) {
  const waitFor = flagValue(flags, 'wait-for', undefined);
  const waitFn = flagValue(flags, 'wait-fn', undefined);
  if (waitFor === true) throw new UsageError('--wait-for expects a CSS selector');
  if (waitFn === true) throw new UsageError('--wait-fn expects a JS expression');
  const waitMs = flagInt(flags, 'wait-ms', undefined);
  const settleMs = flagInt(flags, 'settle-ms', undefined);
  const waitUntil = flagValue(flags, 'wait-until', 'load');
  return {
    waitFor,
    waitFn,
    waitMs,
    settleMs,
    waitUntil,
    waitState: flagValue(flags, 'wait-state', 'visible'),
    timeout: actionTimeout,
  };
}

export async function applyWaits(page, { waitFor, waitFn, waitMs, settleMs, waitState = 'visible', timeout = 5000 } = {}) {
  if (waitFor) {
    await page.locator(waitFor).first().waitFor({ state: waitState, timeout });
  }
  if (waitFn) {
    await page.waitForFunction(waitFn, undefined, { timeout });
  }
  if (waitMs !== undefined && waitMs !== null) await page.waitForTimeout(waitMs);
  if (settleMs !== undefined && settleMs !== null) await page.waitForTimeout(settleMs);
}

// ---------------------------------------------------------------------------
// Metrics & screenshots
// ---------------------------------------------------------------------------

export function collectMetricsInPage() {
  const de = document.documentElement;
  const body = document.body;
  const bodyStyle = body ? getComputedStyle(body) : null;
  const images = Array.from(document.images || []);
  return {
    title: document.title,
    url: location.href,
    readyState: document.readyState,
    viewport: {
      width: window.innerWidth,
      height: window.innerHeight,
      devicePixelRatio: window.devicePixelRatio,
      scrollX: Math.round(window.scrollX),
      scrollY: Math.round(window.scrollY),
    },
    document: {
      scrollWidth: de ? de.scrollWidth : 0,
      scrollHeight: de ? de.scrollHeight : 0,
      clientWidth: de ? de.clientWidth : 0,
      clientHeight: de ? de.clientHeight : 0,
      horizontalOverflow: de ? de.scrollWidth > window.innerWidth + 1 : false,
    },
    bodyFontFamily: bodyStyle ? bodyStyle.fontFamily : null,
    elementCount: document.querySelectorAll('*').length,
    images: { total: images.length, broken: images.filter((img) => img.complete && img.naturalWidth === 0).length },
    fontsStatus: document.fonts ? document.fonts.status : null,
  };
}

export async function collectPageMetrics(page) {
  return page.evaluate(collectMetricsInPage);
}

export function parseClip(spec) {
  if (spec === undefined || spec === null || spec === false) return undefined;
  if (spec === true || spec === '') throw new UsageError('--clip expects "x,y,width,height"');
  const parts = String(spec).split(',').map((s) => Number(s.trim()));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
    throw new UsageError(`--clip expects "x,y,width,height", got: ${spec}`);
  }
  const [x, y, width, height] = parts;
  return { x, y, width, height };
}

export async function takeScreenshot(page, outDir, options = {}) {
  const {
    fileName,
    selector,
    fullPage = false,
    clip,
    type = 'png',
    quality,
    animations = 'disabled',
    timeout = 10000,
  } = options;
  const shotType = String(type).toLowerCase() === 'jpeg' || String(type).toLowerCase() === 'jpg' ? 'jpeg' : 'png';
  const ext = shotType === 'jpeg' ? '.jpg' : '.png';
  let base = fileName || 'shot';
  if (!path.extname(base)) base += ext;
  else if (shotType === 'jpeg' && base.endsWith('.jpeg')) base = base.replace(/\.jpeg$/, '.jpg');
  const filePath = path.isAbsolute(base) ? base : path.join(outDir, base);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });

  const common = { path: filePath, type: shotType, animations, timeout };
  if (shotType === 'jpeg') common.quality = quality !== undefined ? quality : 80;
  if (animations === 'disabled') common.caret = 'hide';

  let result = { path: filePath, type: shotType };
  if (selector) {
    const locator = page.locator(selector).first();
    await locator.waitFor({ state: 'visible', timeout });
    if (shotType === 'jpeg') {
      const buf = await locator.screenshot({ type: 'jpeg', quality: common.quality, animations, timeout });
      fs.writeFileSync(filePath, buf);
      result.bytes = buf.length;
    } else {
      await locator.screenshot({ path: filePath, animations, timeout });
      result.bytes = fs.statSync(filePath).size;
    }
    result.selector = selector;
    result.box = await locator.boundingBox();
  } else {
    if (clip && typeof clip === 'object') common.clip = clip;
    common.fullPage = Boolean(fullPage) && !clip;
    await page.screenshot(common);
    result.bytes = fs.statSync(filePath).size;
    result.fullPage = common.fullPage;
    if (clip && typeof clip === 'object') result.clip = clip;
  }
  return result;
}

// ---------------------------------------------------------------------------
// GM shim (for userscript testing)
// ---------------------------------------------------------------------------

/**
 * Self-contained init script (serialized by Playwright into every frame).
 * Options: { cspFallback?: boolean }
 */
export function gmShimFactory(options) {
  const opts = options || {};
  window.__gmStore = window.__gmStore || {};
  window.__gmClipboard = window.__gmClipboard || '';
  window.__gmMenu = window.__gmMenu || [];
  window.__gmStyleCount = window.__gmStyleCount || 0;
  const store = window.__gmStore;

  window.GM_getValue = function (key, defaultValue) {
    return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : defaultValue;
  };
  window.GM_setValue = function (key, value) {
    store[key] = value;
  };
  window.GM_deleteValue = function (key) {
    delete store[key];
  };
  window.GM_listValues = function () {
    return Object.keys(store);
  };
  window.GM_setClipboard = function (text) {
    window.__gmClipboard = String(text);
  };
  window.GM_registerMenuCommand = function (name, fn, accessKey) {
    window.__gmMenu.push({ name, fn, accessKey });
    return name;
  };

  if (opts.cspFallback) {
    // Simulate a runtime where constructed stylesheets are unavailable via
    // replaceSync(), forcing the userscript to probe <style>; GM_addStyle then
    // bypasses page CSP with adoptedStyleSheets (like Via's privileged API).
    const OrigSheet = window.CSSStyleSheet;
    const origReplace = OrigSheet.prototype.replaceSync;
    delete OrigSheet.prototype.replaceSync;
    window.GM_addStyle = function (css) {
      const sheet = new OrigSheet();
      origReplace.call(sheet, css);
      document.adoptedStyleSheets = document.adoptedStyleSheets.concat([sheet]);
      window.__gmStyleCount++;
      return sheet;
    };
  } else {
    window.GM_addStyle = function (css) {
      const style = document.createElement('style');
      style.textContent = css;
      (document.head || document.documentElement).appendChild(style);
      window.__gmStyleCount++;
      return style;
    };
  }
}

export async function installGmShim(context, options = {}) {
  await context.addInitScript(gmShimFactory, { cspFallback: Boolean(options.cspFallback) });
}

export async function readGmState(page) {
  return page.evaluate(() => ({
    store: { ...(window.__gmStore || {}) },
    clipboard: window.__gmClipboard || '',
    menu: (window.__gmMenu || []).map((m) => ({ name: m.name, accessKey: m.accessKey || null })),
    hasMenuFns: (window.__gmMenu || []).map((m) => typeof m.fn === 'function'),
    styleCount: window.__gmStyleCount || 0,
  }));
}

// ---------------------------------------------------------------------------
// Local static server
// ---------------------------------------------------------------------------

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.zip': 'application/zip',
  '.har': 'application/json; charset=utf-8',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
};

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/**
 * Start a static file server on 127.0.0.1 (default) or given host.
 * Options: { host, port, defaultFile, listing, quiet }
 */
export async function startStaticServer(rootDir, options = {}) {
  const {
    host = '127.0.0.1',
    port = 0,
    defaultFile = 'index.html',
    listing = false,
    quiet = true,
  } = options;
  const root = path.resolve(rootDir);
  if (!fs.existsSync(root)) throw new Error(`Static server root does not exist: ${root}`);

  const server = http.createServer((req, res) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Method Not Allowed');
        return;
      }
      const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
      let pathname;
      try {
        pathname = decodeURIComponent(url.pathname);
      } catch {
        res.writeHead(400);
        res.end('Bad Request');
        return;
      }
      let full = path.resolve(root, '.' + pathname);
      const rel = path.relative(root, full);
      if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }
      let stat = null;
      try {
        stat = fs.statSync(full);
      } catch {
        stat = null;
      }
      if (stat && stat.isDirectory()) {
        const index = defaultFile ? path.join(full, defaultFile) : null;
        if (!listing && index && fs.existsSync(index) && fs.statSync(index).isFile()) {
          full = index;
          stat = fs.statSync(full);
        } else if (listing) {
          const entries = fs.readdirSync(full, { withFileTypes: true })
            .filter((e) => !e.name.startsWith('.'))
            .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
          const basePath = pathname.endsWith('/') ? pathname : pathname + '/';
          const parent = basePath === '/' ? '' : `<li><a href="../">../</a></li>`;
          const items = entries.map((e) => {
            const href = basePath + encodeURIComponent(e.name) + (e.isDirectory() ? '/' : '');
            const label = e.name + (e.isDirectory() ? '/' : '');
            let size = '';
            if (!e.isDirectory()) {
              try {
                size = ` <span style="color:#888">(${fs.statSync(path.join(full, e.name)).size} B)</span>`;
              } catch {}
            }
            return `<li><a href="${escapeHtml(href)}">${escapeHtml(label)}</a>${size}</li>`;
          });
          const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Index of ${escapeHtml(basePath)}</title><style>body{font-family:system-ui,sans-serif;padding:16px;line-height:1.7}code{background:#f2f2f2;padding:1px 5px;border-radius:4px}</style><h3>Index of <code>${escapeHtml(basePath)}</code></h3><ul>${parent}${items.join('')}</ul>`;
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(req.method === 'HEAD' ? undefined : html);
          return;
        } else {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not Found');
          return;
        }
      }
      if (!stat) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }
      if (!stat.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }

      const contentType = MIME[path.extname(full).toLowerCase()] || 'application/octet-stream';
      const total = stat.size;
      const range = req.headers.range;
      let start = 0;
      let end = total - 1;
      let status = 200;
      const headers = {
        'Content-Type': contentType,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
      };
      if (range) {
        const m = /^bytes=(\d*)-(\d*)$/.exec(range);
        if (m && (m[1] || m[2])) {
          if (m[1]) {
            start = Number(m[1]);
            end = m[2] ? Math.min(Number(m[2]), total - 1) : total - 1;
          } else {
            // Suffix range: bytes=-N -> last N bytes.
            const suffix = Number(m[2]);
            start = Math.max(0, total - suffix);
            end = total - 1;
          }
          if (total === 0 || start > end || start >= total) {
            res.writeHead(416, { 'Content-Range': `bytes */${total}` });
            res.end();
            return;
          }
          status = 206;
          headers['Content-Range'] = `bytes ${start}-${end}/${total}`;
        }
      }
      headers['Content-Length'] = String(end - start + 1);
      res.writeHead(status, headers);
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      const stream = fs.createReadStream(full, { start, end });
      stream.on('error', () => {
        res.destroy();
      });
      stream.pipe(res);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Internal Server Error: ' + errorMessage(err));
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const addr = server.address();
  const displayHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  const baseUrl = `http://${displayHost}:${addr.port}`;
  if (!quiet) {
    process.stderr.write(`[static] serving ${root} at http://${host}:${addr.port}\n`);
  }
  return {
    server,
    root,
    host,
    port: addr.port,
    baseUrl,
    url: baseUrl,
    close() {
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

// ---------------------------------------------------------------------------
// Touch helpers (Chromium CDP)
// ---------------------------------------------------------------------------

export function parsePoint(spec) {
  if (!spec || spec === true) throw new UsageError('Expected point "x,y"');
  const parts = String(spec).split(',').map((s) => Number(s.trim()));
  if (parts.length !== 2 || parts.some((n) => !Number.isFinite(n))) {
    throw new UsageError(`Expected point "x,y", got: ${spec}`);
  }
  return { x: parts[0], y: parts[1] };
}

export function parseTouchDragSpec(spec) {
  const parts = String(spec).split(',').map((s) => Number(s.trim()));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
    throw new UsageError(`--touch-drag expects "x1,y1,x2,y2", got: ${spec}`);
  }
  return { from: { x: parts[0], y: parts[1] }, to: { x: parts[2], y: parts[3] } };
}

export async function touchDrag(page, options = {}) {
  const {
    from,
    to,
    steps = 10,
    stepDelayMs = 12,
    holdMs = 120,
    releaseMs = 120,
    session,
  } = options;
  if (!from || !to) throw new UsageError('touchDrag requires from {x,y} and to {x,y}');
  const ownSession = !session;
  const client = session || (await page.context().newCDPSession(page));
  try {
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: from.x, y: from.y, id: 1 }],
    });
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      await client.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t, id: 1 }],
      });
      if (stepDelayMs > 0) await page.waitForTimeout(stepDelayMs);
    }
    if (holdMs > 0) await page.waitForTimeout(holdMs);
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    if (releaseMs > 0) await page.waitForTimeout(releaseMs);
  } finally {
    if (ownSession) await client.detach().catch(() => {});
  }
}

export async function touchTap(page, x, y) {
  await page.touchscreen.tap(x, y);
}
