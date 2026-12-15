#!/usr/bin/env node
// Userscript testing scaffold: local fixture server + GM shim + script injection.
// Also exported as a library for project-specific Playwright assertions.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  UsageError,
  applyWaits,
  attachDiagnostics,
  buildContextOptions,
  collectPageMetrics,
  errorMessage,
  flagInt,
  flagValue,
  installGmShim,
  installWatchdog,
  launchBrowser,
  packValue,
  parseCliArgs,
  parsePoint,
  parseTouchDragSpec,
  parseWaitOptions,
  printJson,
  readGmState,
  resolveOutDir,
  resolveTarget,
  startStaticServer,
  takeScreenshot,
  touchDrag,
  writeJsonFile,
} from './lib.mjs';

const RUN_AT_VALUES = ['document-idle', 'document-start'];

/**
 * Inject userscript source into an already-navigated page (document-idle).
 * CSP violations triggered by the script's own probes are ignored when
 * ignoreCspError is true, matching the PocketDevTools experience.
 */
export async function injectUserscriptSource(page, source, { ignoreCspError = true } = {}) {
  try {
    await page.addScriptTag({ content: source });
    return { ignoredCspError: false };
  } catch (err) {
    const msg = errorMessage(err);
    if (ignoreCspError && /Content Security Policy/i.test(msg)) {
      return { ignoredCspError: true };
    }
    throw err;
  }
}

/**
 * Run a userscript against a fixture directory or URL.
 * Returns a structured result; always closes browser and server.
 */
export async function runUserscriptCheck(options = {}) {
  const {
    scriptPath,
    fixtureDir,
    pagePath = '/index.html',
    url,
    runAt = 'document-idle',
    gmShim = true,
    cspFallback = false,
    actions = [],
    expr,
    outDir,
    screenshot = false,
    fullPage = false,
    consoleMode = 'errors',
    overallTimeout = 30000,
    ...pageOptions
  } = options;

  if (!scriptPath) throw new UsageError('Missing --script path/to/script.user.js');
  const absScript = path.resolve(String(scriptPath));
  if (!fs.existsSync(absScript)) throw new UsageError(`Userscript file not found: ${absScript}`);
  const scriptSource = fs.readFileSync(absScript, 'utf8');
  if (!RUN_AT_VALUES.includes(runAt)) {
    throw new UsageError(`--run-at must be document-idle or document-start, got: ${runAt}`);
  }
  if (!fixtureDir && !url) throw new UsageError('Provide --fixture <dir> or --url <url>');
  if (fixtureDir && url) throw new UsageError('Use either --fixture or --url, not both');

  const artifactsDir = resolveOutDir(outDir, { prefix: 'userscript' });
  let server = null;
  let browser = null;
  let context = null;
  let succeeded = false;
  try {
    let targetUrl;
    if (fixtureDir) {
      const absFixture = path.resolve(String(fixtureDir));
      if (!fs.existsSync(absFixture)) throw new UsageError(`Fixture dir not found: ${absFixture}`);
      server = await startStaticServer(absFixture, { host: '127.0.0.1', port: 0, quiet: true });
      const p = String(pagePath || '/index.html');
      targetUrl = server.baseUrl + (p.startsWith('/') ? p : '/' + p);
    } else {
      targetUrl = resolveTarget(url);
    }

    const actionTimeout = pageOptions.actionTimeout ?? 5000;
    const launched = await launchBrowser({ executable: pageOptions.executable });
    browser = launched.browser;
    const contextOptions = buildContextOptions({
      viewport: pageOptions.viewport ?? 'desktop',
      width: pageOptions.width,
      height: pageOptions.height,
      device: pageOptions.device,
      touch: Boolean(pageOptions.touch) || actions.some((a) => a.type === 'tap' || a.type === 'touch-drag'),
      deviceScaleFactor: pageOptions.deviceScaleFactor,
      storageState: pageOptions.storageState,
    });
    context = await browser.newContext(contextOptions);
    if (gmShim) await installGmShim(context, { cspFallback });
    if (runAt === 'document-start') {
      await context.addInitScript({ content: scriptSource });
    }
    const page = await context.newPage();
    page.setDefaultTimeout(actionTimeout);
    page.setDefaultNavigationTimeout(Math.min(overallTimeout, 20000));
    const diag = attachDiagnostics(page, { consoleMode });

    const nav = await page.goto(targetUrl, {
      waitUntil: pageOptions.waitUntil || 'load',
      timeout: Math.min(overallTimeout, 20000),
    });
    if (runAt === 'document-idle') {
      await injectUserscriptSource(page, scriptSource, { ignoreCspError: pageOptions.ignoreCspError !== false });
    }
    const waitOpts = {
      waitFor: pageOptions.waitFor,
      waitFn: pageOptions.waitFn,
      waitMs: pageOptions.waitMs,
      settleMs: pageOptions.settleMs,
      waitState: pageOptions.waitState,
      timeout: actionTimeout,
    };
    await applyWaits(page, waitOpts);

    const actionResults = [];
    for (const action of actions) {
      if (action.type === 'tap') {
        await page.touchscreen.tap(action.x, action.y);
        actionResults.push({ type: 'tap', x: action.x, y: action.y });
      } else if (action.type === 'touch-drag') {
        await touchDrag(page, {
          from: action.from,
          to: action.to,
          steps: action.steps ?? 10,
          stepDelayMs: action.stepDelayMs ?? 12,
          holdMs: action.holdMs ?? 120,
          releaseMs: action.releaseMs ?? 120,
        });
        actionResults.push({
          type: 'touch-drag',
          from: action.from,
          to: action.to,
          scrollAfter: await page.evaluate(() => ({ x: Math.round(window.scrollX), y: Math.round(window.scrollY) })),
        });
      } else {
        throw new UsageError(`Unknown action type: ${action.type}`);
      }
    }
    if (actions.length) {
      await page.waitForTimeout(150);
    }

    const result = {
      ok: true,
      target: targetUrl,
      url: page.url(),
      title: await page.title(),
      script: absScript,
      runAt,
      cspFallback: Boolean(cspFallback),
      gmShim: Boolean(gmShim),
      artifactsDir,
    };
    if (nav) result.httpStatus = nav.status();
    if (expr !== undefined && expr !== null) {
      const value = await page.evaluate(expr);
      Object.assign(result, packValue(value, artifactsDir, { maxChars: pageOptions.maxValueChars ?? 8000 }));
    }
    if (gmShim) result.gm = await readGmState(page);
    if (actionResults.length) result.actions = actionResults;
    if (screenshot) {
      result.screenshot = await takeScreenshot(page, artifactsDir, {
        fileName: 'shot.png',
        fullPage: Boolean(fullPage),
        timeout: Math.min(overallTimeout, 10000),
      });
    }
    result.metrics = await collectPageMetrics(page);
    result.diagnostics = diag.snapshot();
    result.browser = launched.browserInfo;
    result.resultPath = path.join(artifactsDir, 'result.json');
    writeJsonFile(result.resultPath, result);
    succeeded = true;
    return result;
  } finally {
    if (context) await context.close().catch(() => {});
    if (browser) await browser.close().catch(() => {});
    if (server) await server.close().catch(() => {});
    if (!succeeded && !outDir) {
      try {
        fs.rmdirSync(artifactsDir);
      } catch {}
    }
  }
}

const BOOLEANS = [
  'csp-fallback',
  'no-gm-shim',
  'touch',
  'screenshot',
  'full-page',
  'help',
];

const USAGE = `Usage: node scripts/userscript-check.mjs --script <file.user.js> (--fixture DIR | --url URL) [options]

Core:
  --script FILE            Userscript (.user.js) to inject (required)
  --fixture DIR            Serve this directory over http://127.0.0.1:<port>
  --page PATH              Page path served from fixture (default: /index.html)
  --url URL                Use an external/local URL instead of --fixture
  --run-at MODE            document-idle (default) | document-start
  --csp-fallback           GM shim removes CSSStyleSheet.replaceSync and
                           GM_addStyle uses adoptedStyleSheets (CSP fallback test)
  --no-gm-shim             Do not install GM_* shims
  --out DIR                Artifact dir (default: $TMPDIR/headless-browser-toolkit/userscript-<ts>-<pid>)
  --expr JS                Evaluate after loading script/actions; included as value
  --expr-file FILE         Read JS expression from file
  --max-value-chars N      Inline value limit before writing value.json (default: 8000)

Actions (executed in the order given):
  --tap x,y                Touch tap at viewport coordinates (repeatable)
  --touch-drag x1,y1,x2,y2 Touch drag/swipe via CDP (repeatable)

Viewport / waits:
  --viewport SPEC          mobile | tablet | desktop | WxH (default: desktop)
  --device NAME            Playwright device descriptor
  --width N --height N     Override viewport size
  --touch                  Enable hasTouch/isMobile (auto-enabled for tap/drag)
  --dsf N                  deviceScaleFactor
  --storage-state FILE     Reuse saved cookies/localStorage (Playwright storageState JSON)
  --wait-for CSS           Wait until element is visible
  --wait-fn JS             Wait until JS expression is truthy
  --wait-ms N              Extra wait in ms
  --settle-ms N            Post-wait settle delay in ms
  --wait-until EVENT       load | domcontentloaded | networkidle | commit (default: load)
  --screenshot             Save shot.png (with --full-page for full page)
  --console MODE           errors (default) | errors-only | all | none
  --action-timeout MS      Page action timeout (default: 5000)
  --timeout MS             Overall watchdog timeout (default: 30000)
  --executable PATH        Chromium/headless-shell executable to use
  --help                   Show this help

After the run, inspect GM state via --expr, e.g.:
  --expr "({ clip: window.__gmClipboard, menu: window.__gmMenu.map(m => m.name) })"
`;

function buildActionsFromEntries(entries) {
  const actions = [];
  for (const { key, value } of entries) {
    if (key === 'tap') {
      const p = parsePoint(value);
      actions.push({ type: 'tap', x: p.x, y: p.y });
    } else if (key === 'touch-drag') {
      const d = parseTouchDragSpec(value);
      actions.push({ type: 'touch-drag', ...d });
    }
  }
  return actions;
}

async function main() {
  if (process.argv.includes('--help')) {
    process.stdout.write(USAGE);
    return;
  }
  const { positional, flags, entries } = parseCliArgs(process.argv.slice(2), { booleans: BOOLEANS });
  if (!flags.script || flags.script === true) throw new UsageError('Missing --script <file.user.js>');
  if (positional.length) throw new UsageError(`Unexpected positional arguments: ${positional.join(' ')}`);

  let expr = flagValue(flags, 'expr', undefined);
  const exprFile = flagValue(flags, 'expr-file', undefined);
  if (exprFile === true) throw new UsageError('--expr-file expects a file path');
  if (exprFile) {
    if (!fs.existsSync(exprFile)) throw new UsageError(`--expr-file not found: ${exprFile}`);
    expr = fs.readFileSync(exprFile, 'utf8');
  }
  if (expr === true) throw new UsageError('--expr expects a JS expression');

  const overallTimeout = flagInt(flags, 'timeout', 30000);
  const consoleMode = flagValue(flags, 'console', 'errors');
  if (!['errors', 'errors-only', 'all', 'none'].includes(consoleMode)) {
    throw new UsageError(`--console must be errors|errors-only|all|none, got: ${consoleMode}`);
  }
  const stopWatchdog = installWatchdog(overallTimeout, 'userscript-check');
  try {
    const waitOpts = parseWaitOptions(flags);
    const result = await runUserscriptCheck({
      scriptPath: flagValue(flags, 'script', undefined),
      fixtureDir: flagValue(flags, 'fixture', undefined),
      pagePath: flagValue(flags, 'page', '/index.html'),
      url: flagValue(flags, 'url', undefined),
      runAt: flagValue(flags, 'run-at', 'document-idle'),
      gmShim: !flags['no-gm-shim'],
      cspFallback: Boolean(flags['csp-fallback']),
      actions: buildActionsFromEntries(entries),
      expr,
      outDir: flagValue(flags, 'out', undefined),
      screenshot: Boolean(flags.screenshot),
      fullPage: Boolean(flags['full-page']),
      consoleMode,
      overallTimeout,
      actionTimeout: flagInt(flags, 'action-timeout', 5000),
      executable: flagValue(flags, 'executable', undefined),
      viewport: flagValue(flags, 'viewport', 'desktop'),
      width: flagInt(flags, 'width', undefined),
      height: flagInt(flags, 'height', undefined),
      device: flagValue(flags, 'device', undefined),
      touch: Boolean(flags.touch),
      deviceScaleFactor: flagInt(flags, 'dsf', undefined),
      storageState: flagValue(flags, 'storage-state', undefined),
      waitFor: waitOpts.waitFor,
      waitFn: waitOpts.waitFn,
      waitMs: waitOpts.waitMs,
      settleMs: waitOpts.settleMs,
      waitState: waitOpts.waitState,
      waitUntil: waitOpts.waitUntil,
      maxValueChars: flagInt(flags, 'max-value-chars', 8000),
    });
    printJson(result);
  } finally {
    stopWatchdog();
  }
}

const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isDirectRun) {
  main().catch((err) => {
    const usage = err instanceof UsageError;
    printJson({ ok: false, error: errorMessage(err), code: usage ? 'EUSAGE' : 'EFAIL' });
    process.exitCode = usage ? 2 : 1;
  });
}
