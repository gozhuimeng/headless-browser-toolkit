#!/usr/bin/env node
// Take a screenshot (viewport / full page / element / clip) and emit metrics JSON.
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
  parseClip,
  parseWaitOptions,
  printJson,
  resolveOutDir,
  takeScreenshot,
  writeJsonFile,
} from './lib.mjs';

const BOOLEANS = [
  'full-page',
  'touch',
  'no-diagnostics',
  'help',
];

const USAGE = `Usage: node scripts/shot.mjs <url-or-file> [options]

Options:
  --out DIR              Artifact dir (default: <os.tmpdir()>/headless-browser-toolkit/shot-<ts>-<pid>)
  --viewport SPEC        mobile | tablet | desktop | WxH (default: desktop)
  --device NAME          Playwright device descriptor (e.g. "iPhone 13")
  --width N --height N   Override viewport size
  --touch                Enable hasTouch/isMobile (dpr 2 unless --dsf)
  --dsf N                deviceScaleFactor
  --storage-state FILE   Reuse saved cookies/localStorage (Playwright storageState JSON)
  --full-page            Capture full scrollable page
  --selector CSS         Screenshot a single element instead of the page
  --clip x,y,w,h         Screenshot a clip rectangle
  --type png|jpeg        Image format (default: png)
  --quality N            JPEG quality 0-100 (default: 80)
  --wait-for CSS         Wait until element is visible
  --wait-fn JS           Wait until JS expression is truthy
  --wait-ms N            Extra wait in ms
  --settle-ms N          Post-wait settle delay in ms
  --wait-until EVENT     load | domcontentloaded | networkidle | commit (default: load)
  --expr JS              Evaluate JS after waits and include result
  --name FILE            Screenshot filename (default: shot.<ext>)
  --action-timeout MS    Page action/navigation default timeout (default: 5000)
  --timeout MS           Overall watchdog timeout (default: 30000)
  --executable PATH      Chromium/headless-shell executable to use
  --no-diagnostics       Do not collect console/request errors
  --help                 Show this help
`;

async function main() {
  if (process.argv.includes('--help')) {
    process.stdout.write(USAGE);
    return;
  }
  const { positional, flags } = parseCliArgs(process.argv.slice(2), { booleans: BOOLEANS });
  const target = positional[0];
  if (!target) throw new UsageError('Missing target. Run with --help for usage.');
  const expr = flagValue(flags, 'expr', undefined);
  if (expr === true) throw new UsageError('--expr expects a JS expression');
  const selector = flagValue(flags, 'selector', undefined);
  if (selector === true) throw new UsageError('--selector expects a CSS selector');
  const deviceName = flagValue(flags, 'device', undefined);
  if (deviceName === true) throw new UsageError('--device expects a device name');
  const screenshotName = flagValue(flags, 'name', undefined);
  if (screenshotName === true) throw new UsageError('--name expects a file name');
  const clip = parseClip(flagValue(flags, 'clip', undefined));
  const imageType = flagValue(flags, 'type', 'png');
  if (imageType === true) throw new UsageError('--type expects png or jpeg');

  const overallTimeout = flagInt(flags, 'timeout', 30000);
  const actionTimeout = flagInt(flags, 'action-timeout', 5000);
  const stopWatchdog = installWatchdog(overallTimeout, 'shot');
  const outArg = flagValue(flags, 'out', undefined);
  const outDir = resolveOutDir(outArg, { prefix: 'shot' });
  let browser;
  let context;
  let succeeded = false;
  try {
    const launched = await launchBrowser({ executable: flagValue(flags, 'executable', undefined) });
    browser = launched.browser;
    const viewportArg = flagValue(flags, 'viewport', 'desktop');
    const created = await createPage(browser, {
      viewport: viewportArg,
      width: flagInt(flags, 'width', undefined),
      height: flagInt(flags, 'height', undefined),
      device: deviceName,
      touch: Boolean(flags.touch),
      deviceScaleFactor: flagInt(flags, 'dsf', undefined),
      storageState: flagValue(flags, 'storage-state', undefined),
      actionTimeout,
      navigationTimeout: Math.min(overallTimeout, 20000),
    });
    context = created.context;
    const page = created.page;
    const diag = flags['no-diagnostics'] ? null : attachDiagnostics(page);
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
      viewportSpec: deviceName ? `device:${deviceName}` : viewportArg,
      artifactsDir: outDir,
    };
    if (nav.response) result.httpStatus = nav.response.status();

    if (expr) {
      const value = await page.evaluate(expr);
      Object.assign(result, packValue(value, outDir));
    }

    result.metrics = await collectPageMetrics(page);
    result.screenshot = await takeScreenshot(page, outDir, {
      fileName: screenshotName,
      selector,
      fullPage: Boolean(flags['full-page']),
      clip,
      type: imageType,
      quality: flagInt(flags, 'quality', undefined),
      timeout: Math.min(overallTimeout, 10000),
    });
    if (diag) result.diagnostics = diag.snapshot();
    result.browser = launched.browserInfo;
    result.summaryPath = writeJsonFile(path.join(outDir, 'summary.json'), result);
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
