---
name: headless-browser-toolkit
description: Headless Chromium toolkit for verifying web pages and userscripts in WSL/Linux/Windows without a UI browser — screenshots, DOM/computed-style probing, console and network error summaries, GM_* API shims, CSP fallback, Shadow DOM and CDP touch tests, plus artifact serving for remote devices.
---

# Headless Browser Toolkit（无头 Chromium 工具包）

用于在 WSL / Linux / Windows 里用无头 Chromium 完成网页与油猴脚本的验证、回归和“远程眼睛”探测。
本 skill 自带独立依赖（`node_modules/playwright`），不要求业务项目在 `package.json` 里安装 Playwright，
Chromium 复用用户级缓存（Linux/WSL `~/.cache/ms-playwright/`，Windows `%LOCALAPPDATA%\ms-playwright`，
macOS `~/Library/Caches/ms-playwright/`；可用 `PLAYWRIGHT_BROWSERS_PATH` 覆盖）。

**何时使用：**
- 验证前端改动的 DOM、计算样式、布局、截图、控制台报错、失败请求。
- 验证油猴脚本（GM API shim、菜单命令、剪贴板、CSP 降级、Shadow DOM、触摸拖动/轻点）。
- 复现用户描述的页面并读取关键信息（URL + 选择器/文本即可）。
- 需要把截图/Trace/JSON 存下来并让手机或其他设备查看。

**何时不要只靠它下结论：** 真机 Android WebView / Via 行为、登录/验证码/2FA、音视频编解码、真实触摸手感等，
见 `references/limitations.md`。详细配方（登录态、网络 mock、Trace、时钟、CDP 连接等）见 `references/recipes.md`。

---

## 环境与依赖

- 工作目录：以下命令均在 **skill 目录** 下执行（或把 `scripts/...` 换成 skill 的绝对路径）。
- 依赖：`package.json` 声明 `playwright: ^1.66.0`（非固定版本）；`npm install` **不会**下载浏览器。
  迁移 skill 目录时请一并复制 `node_modules/` 与 `package-lock.json`；若缺失则在 skill 目录执行 `npm install`。
- 浏览器缓存：按平台自动定位（Linux/WSL `~/.cache/ms-playwright/`，Windows `%LOCALAPPDATA%\ms-playwright`，
  macOS `~/Library/Caches/ms-playwright/`；用户级、同用户跨项目共享；可用 `PLAYWRIGHT_BROWSERS_PATH` 改路径且设置后只查该目录）。
  脚本会自动探测并用 `executablePath` 复用缓存中的 `chromium_headless_shell-*`（优先）或 `chromium-*`，
  所以升级 Playwright 包通常**不会**触发重新下载；只有缺少可用浏览器或手动运行 install 才会下载。
- 安装浏览器（仅在自检提示缺失或想升级浏览器时执行）：
  - 纯无头：`npx playwright install chromium --only-shell`（约 291MB，足够本 skill 全部功能）
  - 完整 Chromium：`npx playwright install chromium`（额外约 424MB，含 ffmpeg ~5MB）
  - 系统依赖缺库时（仅 Linux/WSL 可能需要）：`npx playwright install-deps chromium`（需要 sudo/apt）
  - 中文字体：Linux/WSL 缺少时 `sudo apt-get install -y fonts-noto-cjk`；Windows 通常自带微软雅黑/宋体，`check-env.mjs` 会检查 `%WINDIR%\Fonts`
- 指定其他浏览器：`--executable /path/to/chrome`（Windows 可为 `C:\...\chrome.exe`）或环境变量 `HBT_EXECUTABLE`。
- 产物根目录：系统临时目录下的 `headless-browser-toolkit/`（Linux `/tmp/headless-browser-toolkit/`，Windows `%TEMP%\headless-browser-toolkit\`），可用环境变量 `HBT_ARTIFACT_ROOT` 覆盖。
- Windows 说明：`node scripts/...`、`npm install`、`npx playwright install ...` 在 PowerShell/cmd 中通用；bash 示例的 `\` 续行在 PowerShell 可去掉或改用反引号，`/tmp/...` 可换 `$env:TEMP\...`。WSL 与 Windows 的浏览器二进制缓存不共享，两个环境需各自安装；PowerShell 若拦截 `.ps1` 可改用 `npm.cmd`/`npx.cmd`。
- 运行前自检：

```bash
node scripts/check-env.mjs
```

输出 JSON 包含 Node 版本、Playwright 版本及期望 revision、缓存中浏览器及大小、CJK 字体、安装命令提示。
`ok:false` 时退出码为 1。自测整套工具：`node tests/smoke.mjs`（或 `npm run self-check`，约 8–15 秒，Windows 实测约 12 秒，需已缓存浏览器）。

---

## 决策流程

1. **只看页面 / 截图 / 提取信息** → `shot.mjs`（截图 + 基本指标）或 `probe.mjs`（求值 + 错误诊断）。
2. **测油猴脚本** → `userscript-check.mjs`（本地静态服务 + GM shim + 注入 + 可选触摸动作/截图/求值）。
3. **需要复杂断言/多步骤交互** → 在项目自己的 `tests/*.mjs` 里 `import` 本 skill 的 `scripts/lib.mjs`（见下），
   项目专属用例留在项目仓库，不塞进 skill。
4. **把产物给远程设备看** → `serve-artifacts.mjs <目录>`；Trace 用 `npx playwright show-trace`（见 recipes）。
5. **环境/安装问题** → `check-env.mjs`，按提示安装，不要盲目重装。

---

## 命令速查

### 1. `shot.mjs` — 截图 + 指标

```bash
# 本地文件全页截图（移动端视口）
node scripts/shot.mjs ./demo.html --viewport mobile --full-page --out /tmp/demo-shot

# URL 元素截图（JPEG）+ 等待选择器 + 求值
node scripts/shot.mjs http://127.0.0.1:5173/ --wait-for "#app" --selector ".card" \
  --type jpeg --quality 80 --expr "document.querySelector('h1')?.textContent"

# 设备描述符 / 局部 clip
node scripts/shot.mjs https://example.com --device "iPhone 13" --clip 0,0,390,400
```

常用参数：`--viewport mobile|tablet|desktop|WxH`、`--device`、`--width/--height`、`--touch`、`--dsf`、
`--storage-state FILE`、`--full-page`、`--selector CSS`、`--clip x,y,w,h`、`--type png|jpeg`、`--quality`、
`--wait-for`、`--wait-fn`、`--wait-ms`、`--settle-ms`、`--wait-until`、`--expr`、`--out DIR`、`--name FILE`、
`--timeout MS`、`--executable`。
输出 JSON：截图路径/字节数、页面 metrics（标题、viewport、滚动尺寸、横向溢出、字体、元素数、图片损坏数）、
可选 `value`、`diagnostics`、`browser`、`summaryPath`（`<out>/summary.json`）。

### 2. `probe.mjs` — 打开页面 + 求值 + 诊断

```bash
node scripts/probe.mjs http://127.0.0.1:5173/ --wait-for "#app" \
  --expr "({ title: document.title, buttons: [...document.querySelectorAll('button')].map(b => b.textContent.trim()) })" \
  --screenshot

# 从文件读表达式 + 全量控制台日志 + 移动端
node scripts/probe.mjs https://example.com --viewport mobile --console all \
  --expr-file ./check.js --out .artifacts/probe
```

常用参数：与 `shot` 相同的视口/等待/`--storage-state` 参数，外加 `--expr` / `--expr-file`、
`--console errors|errors-only|all|none`（默认 `errors` = 收集 console error 和 warning）、`--screenshot`、
`--full-page`、`--max-value-chars N`。
输出 JSON：`value`（过大时截断为 `valuePreview` 并写入 `valueFile`）、`metrics`、
`diagnostics`（`pageErrors`、`consoleErrors`、`consoleWarnings`、`failedRequests`、`httpErrors`、`totals`，每类最多保留 50 条并置 `truncated`）。
完整结果写入 `<out>/result.json`。

### 3. `userscript-check.mjs` — 油猴脚本测试脚手架

```bash
# 基本检查：注入脚本 → 等浮标出现 → 读取 GM 状态
node scripts/userscript-check.mjs \
  --script ./dist/my.user.js \
  --fixture ./tests/fixtures --page /basic.html \
  --viewport mobile --wait-for ".my-fab" \
  --expr "({ clip: window.__gmClipboard, menu: window.__gmMenu.map(m => m.name), store: window.__gmStore })"

# CSP 降级场景（GM_addStyle 用 adoptedStyleSheets 绕过 CSP）
node scripts/userscript-check.mjs --script ./dist/my.user.js \
  --fixture ./tests/fixtures --page /csp.html --csp-fallback \
  --wait-for ".my-ui" --screenshot

# 触摸动作按命令行顺序执行：轻点、滑动（CDP 分步 touchMove）
node scripts/userscript-check.mjs --script ./dist/my.user.js \
  --fixture ./tests/fixtures --page /basic.html --viewport mobile \
  --tap 350,700 --touch-drag 200,560,200,380 \
  --expr "({ scrollY: window.scrollY, clicks: window.__pageClicks })"
```

核心参数：
- `--script FILE`（必填）、`--fixture DIR` 或 `--url URL`、`--page PATH`（fixture 下默认 `/index.html`）。
- `--run-at document-idle`（默认，`addScriptTag`）或 `document-start`（`addInitScript`）。
- `--csp-fallback`：启用“类 Via”GM shim——保存 `CSSStyleSheet.prototype.replaceSync` 后删除它，
  使脚本探测 `<style>` 失败，`GM_addStyle` 改用 `adoptedStyleSheets` 绕过 `style-src 'self'`。
- `--no-gm-shim`、`--expr` / `--expr-file`、`--tap x,y`、`--touch-drag x1,y1,x2,y2`（可重复，按出现顺序执行）、
  `--screenshot`、`--full-page`、`--out`、`--storage-state`、视口/等待/超时参数同 shot。
- 输出 JSON 额外含 `gm`（`store`、`clipboard`、`menu`、`styleCount`）、`actions`（拖动后的滚动位置）、
  `diagnostics`、`metrics`，完整结果在 `<out>/result.json`。

**GM shim 提供：** `GM_getValue` / `GM_setValue`（内存 `window.__gmStore`）、`GM_deleteValue` / `GM_listValues`、
`GM_setClipboard`（写入 `window.__gmClipboard`）、`GM_registerMenuCommand`（存入 `window.__gmMenu = [{name, fn, accessKey}]`）、
`GM_addStyle`（普通模式追加 `<style>`；`--csp-fallback` 用 `adoptedStyleSheets`，`window.__gmStyleCount` 仅统计 `GM_addStyle` 调用次数——脚本走 constructed stylesheet 路径时为 0 属正常）。
触发菜单命令可在 `--expr` 中调用 `window.__gmMenu.find(m => m.name === '...')?.fn()`。

> 已知注意点：严格 CSP 下脚本探测 `<style>` 会导致 `addScriptTag` 抛出包含 `Content Security Policy` 的 evaluation error；
> `userscript-check` 默认忽略该错误后继续等待/求值。若脚本自身确实因 CSP 失败，用 `--wait-for` 或 `--expr` 断言 UI/状态确认。
> 该探针还可能在 `diagnostics.consoleErrors` 留下 1 条 CSP 违规摘要（`pageErrors` 仍应为空）；这是预期噪声，
> 断言以 UI/样式状态与 `pageErrors` 为准。
> `--csp-fallback` 会删除 `replaceSync`，只用于该降级用例；普通用例不要加。
> 测试模板：`templates/fixture-csp.html`（请通过 `--fixture` 用 http 提供，不要 `file://`）。

### 4. `serve-artifacts.mjs` — 给远程设备看产物

```bash
node scripts/serve-artifacts.mjs /tmp/headless-browser-toolkit --port 8765 --host 0.0.0.0
# 仅本机查看：--host 127.0.0.1
```

启动后打印 JSON（`localUrl`、`lanUrls`、`dir`、`port`），带目录列表、Range 支持（视频拖动）。
其他设备通过 `lanUrls` 或 WSL / Windows 主机 IP、端口转发访问（Windows 首次监听 0.0.0.0 可能触发防火墙放行提示）。产物可能含页面文本、带 token 的 URL 与截图，只在可信网络使用。

---

## 输出约定

- **stdout 只输出一个 JSON**（`ok:true|false`）；错误时为 `{ ok:false, error, code:'EUSAGE'|'EFAIL' }`。
- 退出码：`0` 成功；`1` 运行失败；`2` 参数/用法错误；`124` 超过 `--timeout` 被 watchdog 终止。
- 默认产物目录：系统临时目录下的 `headless-browser-toolkit/<脚本前缀>-<时间戳>-<pid>/`（Linux `/tmp/headless-browser-toolkit/`，Windows `%TEMP%\headless-browser-toolkit\`）；`--out DIR` 可写到项目内（如 `.artifacts/`）或其他指定位置。
- `value` 默认内联上限 8000 字符；超过时写 `<out>/value.json` 并返回 `truncated:true`、`valuePreview`、`valueFile`。
- diagnostics 只保留摘要与有限条目，不倾倒整页 HTML / 全部日志 / base64 图片。需要大结果时用 `--expr` 自己裁剪返回字段。
- 所有命令默认 `--timeout 30000`（overall watchdog）、页面 action timeout 5000ms、导航超时不超过 20s；页面可能永久等待，按需调大 `--timeout`。

---

## 在项目测试中复用 `lib.mjs`

项目自带测试可直接 `import` 本 skill 的库，复用浏览器探测、GM shim、静态服务、诊断与触摸：

```js
import assert from 'node:assert/strict';
import {
  launchBrowser, createPage, attachDiagnostics, startStaticServer,
  installGmShim, readGmState, touchDrag, touchTap, resolveOutDir, applyWaits,
} from '<skill>/scripts/lib.mjs';
import { injectUserscriptSource } from '<skill>/scripts/userscript-check.mjs';
import fs from 'node:fs';

const server = await startStaticServer('./tests/fixtures');
const { browser } = await launchBrowser();
const { context, page } = await createPage(browser, { viewport: 'mobile' });
await installGmShim(context);
const diag = attachDiagnostics(page);
await page.goto(`${server.baseUrl}/basic.html`);
await injectUserscriptSource(page, fs.readFileSync('./dist/my.user.js', 'utf8'));
await page.locator('.my-fab').waitFor({ state: 'visible', timeout: 4000 });
// ... 自己的选择器、断言、touchDrag(page, { from, to })、page.evaluate ...
assert.equal((await readGmState(page)).clipboard, '...');
assert.deepEqual(diag.snapshot().pageErrors, []);
await context.close();
await browser.close();
await server.close();
```

Windows 下模块路径必须是 `file://` URL（Node ESM 不接受裸 `C:\...` 作为 import 路径，否则会报 `ERR_UNSUPPORTED_ESM_URL_SCHEME`）：

```js
import { pathToFileURL } from 'node:url';
import path from 'node:path';
const skillDir = 'C:\\Users\\you\\.config\\opencode\\skills\\headless-browser-toolkit';
const { launchBrowser, createPage, installGmShim, startStaticServer, touchDrag, readGmState } =
  await import(pathToFileURL(path.join(skillDir, 'scripts', 'lib.mjs')).href);
const { injectUserscriptSource } = await import(
  pathToFileURL(path.join(skillDir, 'scripts', 'userscript-check.mjs')).href
);
// 也可以直接静态 import 'file:///C:/Users/you/.../scripts/lib.mjs'（路径中的空格/中文需 URL 编码）
```

常用导出（均来自 `scripts/lib.mjs`，除非注明）：
- 启动/页面：`launchBrowser`、`resolveBrowserExecutable`、`executableNamesForPlatform`、`getBrowserCacheRoot`、`getPlaywrightInfo`、`createPage`、`buildContextOptions`、`resolveViewport`、`navigate`、`applyWaits`、`installWatchdog`、`chromium`、`devices`、`loadPlaywright`。
- 诊断/数据：`attachDiagnostics`、`collectPageMetrics`、`takeScreenshot`、`packValue`、`readGmState`。
- GM/服务：`gmShimFactory`、`installGmShim`、`startStaticServer`、`injectUserscriptSource`（来自 `userscript-check.mjs`）、`runUserscriptCheck`（来自 `userscript-check.mjs`）。
- 触摸：`touchDrag(page, { from:{x,y}, to:{x,y}, steps, holdMs, stepDelayMs })`、`touchTap(page, x, y)`、`parsePoint`、`parseTouchDragSpec`。
- 路径/CLI：`resolveTarget`、`resolveOutDir`、`writeJsonFile`、`parseCliArgs`、`flagValue`、`flagList`、`flagInt`、`printJson`。

---

## 常见坑与约定

- 每个用例用独立 `context` 隔离存储；结束务必 `await context.close(); await browser.close();`（每实例约 200–400MB 内存）。
- 优先显式等待（`--wait-for` / `--wait-fn` / `locator.waitFor`），避免固定 `waitForTimeout`；手势步骤间可有 10–120ms 停顿。
- 触摸必须 `hasTouch: true`（`--viewport mobile` 或 `--touch`/`--tap`/`--touch-drag` 会自动开启）；拖动用 CDP，松手前 120ms 停顿可避免惯性滚动。
- 跨页导航或大面积 DOM 切换后立即合成触摸（`--tap` / `touchTap`）可能丢失首次点击；先等待目标可见，或加 50–150ms 的 settle / `--settle-ms`。
- open shadow root 可被 Playwright 定位器穿透；**closed shadow root 不可穿透**，测试时由被测脚本提供 opt-in 调试钩子（如 html 属性）切换为 open，正式环境保持 closed。
- 定位器严格模式可能匹配隐藏的兜底弹窗按钮；测试选择器限定到操作区。
- 行内元素跨行时 `boundingBox()` 是并集；点击测试用 `getClientRects()` 的单行矩形。
- 交互后若面板/高亮随状态变化，先关闭再进入下一步，避免断言失败级联超时。
- CSP 用例必须走 http 静态服务（`--fixture`），不要用 `file://`；`'self'` 语义不同。
- 不要把远程调试端口或 artifact 服务暴露到公网。
- 更多已知坑与无头限制见 `references/limitations.md`；配方见 `references/recipes.md`。
