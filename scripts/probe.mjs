#!/usr/bin/env node
// Open a page, optionally evaluate JS, collect metrics + console/error/request diagnostics.
import fs from 'node:fs';
import path from 'node:path';
import {
  UsageError,
  applyWaits,
  attachDiagnostics,
  collectPageMetrics,
  createPage,
  errorMessage,
  flagInt,
  flagValue,
  installWatchdog,
  isWatchdogTriggered,
  launchBrowser,
  navigate,
  packValue,
  parseCliArgs,
  parseWaitOptions,
  printJson,
  resolveOutDir,
  takeScreenshot,
  writeJsonFile,
} from './lib.mjs';

const BOOLEANS = [
  'touch',
  'screenshot',
  'full-page',
  'help',
];

const USAGE = `Usage: node scripts/probe.mjs <url-or-file> [options]

Options:
  --out DIR               Artifact dir (default: <os.tmpdir()>/headless-browser-toolkit/probe-<ts>-<pid>)
  --expr JS               JS expression/function to evaluate after waits
  --expr-file FILE        Read the JS expression from a file
  --viewport SPEC         mobile | tablet | desktop | WxH (default: desktop)
  --device NAME           Playwright device descriptor
  --width N --height N    Override viewport size
  --touch                 Enable hasTouch/isMobile (dpr 2 unless --dsf)
  --dsf N                 deviceScaleFactor
  --storage-state FILE    Reuse saved cookies/localStorage (Playwright storageState JSON)
  --wait-for CSS          Wait until element is visible
  --wait-fn JS            Wait until JS expression is truthy
  --wait-ms N             Extra wait in ms
  --settle-ms N           Post-wait settle delay in ms
  --wait-until EVENT      load | domcontentloaded | networkidle | commit (default: load)
  --console MODE          errors (default: errors+warnings) | errors-only | all | none
  --screenshot            Also save a screenshot (shot.png)
  --full-page             With --screenshot: capture full page
  --max-value-chars N     Inline value limit before writing value.json (default: 8000)
  --action-timeout MS     Page action timeout (default: 5000)
  --timeout MS            Overall watchdog timeout (default: 30000)
  --executable PATH       Chromium/headless-shell executable to use
  --help                  Show this help

Output: structured JSON with value/metrics/diagnostics; full result also saved to <out>/result.json.
`;

async function main() {
  if (process.argv.includes('--help')) {
    process.stdout.write(USAGE);
    return;
  }
  const { positional, flags } = parseCliArgs(process.argv.slice(2), { booleans: BOOLEANS });
  const target = positional[0];
  if (!target) throw new UsageError('Missing target. Run with --help for usage.');

  let expr = flagValue(flags, 'expr', undefined);
  const exprFile = flagValue(flags, 'expr-file', undefined);
  if (exprFile === true) throw new UsageError('--expr-file expects a file path');
  if (exprFile) {
    if (!fs.existsSync(exprFile)) throw new UsageError(`--expr-file not found: ${exprFile}`);
    expr = fs.readFileSync(exprFile, 'utf8');
  }
  if (expr === true) throw new UsageError('--expr expects a JS expression');

  const overallTimeout = flagInt(flags, 'timeout', 30000);
  const actionTimeout = flagInt(flags, 'action-timeout', 5000);
  const maxValueChars = flagInt(flags, 'max-value-chars', 8000);
  const consoleMode = flagValue(flags, 'console', 'errors');
  if (!['errors', 'errors-only', 'all', 'none'].includes(consoleMode)) {
    throw new UsageError(`--console must be errors|errors-only|all|none, got: ${consoleMode}`);
  }
  const stopWatchdog = installWatchdog(overallTimeout, 'probe');
  const outArg = flagValue(flags, 'out', undefined);
  const outDir = resolveOutDir(outArg, { prefix: 'probe' });
  let browser;
  let context;
  let succeeded = false;
  try {
    const launched = await launchBrowser({ executable: flagValue(flags, 'executable', undefined) });
    browser = launched.browser;
    const created = await createPage(browser, {
      viewport: flagValue(flags, 'viewport', 'desktop'),
      width: flagInt(flags, 'width', undefined),
      height: flagInt(flags, 'height', undefined),
      device: flagValue(flags, 'device', undefined),
      touch: Boolean(flags.touch),
      deviceScaleFactor: flagInt(flags, 'dsf', undefined),
      storageState: flagValue(flags, 'storage-state', undefined),
      actionTimeout,
      navigationTimeout: Math.min(overallTimeout, 20000),
    });
    context = created.context;
    const page = created.page;
    const diag = attachDiagnostics(page, { consoleMode });
    const waitOpts = parseWaitOptions(flags, { actionTimeout });

    const nav = await navigate(page, target, {
      waitUntil: waitOpts.waitUntil,
      timeout: Math.min(overallTimeout, 20000),
    });
    await applyWaits(page, waitOpts);

    const result = {
      ok: true,
      target: nav.requestedUrl,
      url: page.url(),
      title: await page.title(),
      artifactsDir: outDir,
    };
    if (nav.response) result.httpStatus = nav.response.status();

    if (expr !== undefined) {
      const value = await page.evaluate(expr);
      Object.assign(result, packValue(value, outDir, { maxChars: maxValueChars }));
    }

    result.metrics = await collectPageMetrics(page);
    if (flags.screenshot) {
      result.screenshot = await takeScreenshot(page, outDir, {
        fileName: 'shot.png',
        fullPage: Boolean(flags['full-page']),
        timeout: Math.min(overallTimeout, 10000),
      });
    }
    result.diagnostics = diag.snapshot();
    result.browser = launched.browserInfo;
    result.resultPath = path.join(outDir, 'result.json');
    writeJsonFile(result.resultPath, result);
    printJson(result);
    succeeded = true;
  } finally {
    if (context) await context.close().catch(() => {});
    if (browser) await browser.close().catch(() => {});
    if (!succeeded && !outArg) {
      try {
        fs.rmdirSync(outDir);
      } catch {}
    }
    stopWatchdog();
  }
}

main().catch((err) => {
  if (isWatchdogTriggered()) return;
  const usage = err instanceof UsageError;
  printJson({ ok: false, error: errorMessage(err), code: usage ? 'EUSAGE' : 'EFAIL' });
  process.exitCode = usage ? 2 : 1;
});
