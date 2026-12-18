#!/usr/bin/env node
// Serve an artifact directory over HTTP so remote devices can view screenshots/traces.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ARTIFACT_ROOT,
  UsageError,
  errorMessage,
  flagInt,
  flagValue,
  parseCliArgs,
  printJson,
  startStaticServer,
} from './lib.mjs';

const USAGE = `Usage: node scripts/serve-artifacts.mjs [DIR] [options]

Serves files (with directory listing) so another device can view screenshots,
traces, videos or JSON artifacts. Defaults to serving ${ARTIFACT_ROOT}.

Options:
  --dir DIR        Directory to serve (same as positional DIR)
  --host HOST      Bind address (default: 0.0.0.0, reachable from LAN/WSL/Windows host)
  --port N         Port (default: 8765; use 0 for a random free port)
  --quiet          Suppress startup banner on stderr (JSON info still printed)
  --help           Show this help

Security: artifacts may contain page text, URLs with tokens and screenshots.
Only serve on trusted networks; do not expose this port to the public internet.
Stop: Ctrl+C triggers graceful shutdown (SIGINT; SIGBREAK on Windows).
On Windows, Stop-Process/taskkill/SIGTERM terminate the process forcibly without running the shutdown handler.
`;

function lanUrls(port) {
  const urls = [];
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    for (const info of list || []) {
      if (info.family === 'IPv4' && !info.internal) urls.push(`http://${info.address}:${port}`);
    }
  }
  return urls;
}

async function main() {
  if (process.argv.includes('--help')) {
    process.stdout.write(USAGE);
    return;
  }
  const { positional, flags } = parseCliArgs(process.argv.slice(2), { booleans: ['quiet', 'help'] });
  const rawDir = flagValue(flags, 'dir', positional[0]) || ARTIFACT_ROOT;
  if (rawDir === true) throw new UsageError('Missing artifact directory');
  const dir = path.resolve(String(rawDir));
  if (!fs.existsSync(dir)) throw new UsageError(`Directory not found: ${dir}`);
  if (!fs.statSync(dir).isDirectory()) throw new UsageError(`Not a directory: ${dir}`);
  const host = String(flagValue(flags, 'host', '0.0.0.0'));
  const port = flagInt(flags, 'port', 8765);

  const serverInfo = await startStaticServer(dir, {
    host,
    port,
    listing: true,
    quiet: Boolean(flags.quiet),
  });

  const wildcardHost = host === '0.0.0.0' || host === '::' || host === '';
  const loopbackHost = host === '127.0.0.1' || host === '::1' || host.toLowerCase() === 'localhost';
  const localUrl = `http://${wildcardHost ? '127.0.0.1' : host}:${serverInfo.port}/`;
  const result = {
    ok: true,
    dir,
    host,
    port: serverInfo.port,
    localUrl,
    lanUrls: wildcardHost
      ? lanUrls(serverInfo.port)
      : loopbackHost
        ? []
        : [`http://${host}:${serverInfo.port}/`],
  };
  // Compact single line so callers can read startup info while the server keeps running.
  process.stdout.write(JSON.stringify(result) + '\n');

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    await serverInfo.close().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  if (process.platform === 'win32') process.on('SIGBREAK', shutdown);
}

main().catch((err) => {
  const usage = err instanceof UsageError;
  printJson({ ok: false, error: errorMessage(err), code: usage ? 'EUSAGE' : 'EFAIL' });
  process.exitCode = usage ? 2 : 1;
});
