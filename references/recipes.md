# 配方（recipes）

以下代码默认在 **skill 目录** 执行，或按路径引用 `scripts/lib.mjs`。项目专属测试放到各自仓库的 `tests/` 中，
通过 `import` 复用 lib 即可。业务项目没有安装 `playwright` 时，把示例里的
`import { chromium } from 'playwright'` 换成 `import { chromium, loadPlaywright } from '<skill>/scripts/lib.mjs'`
（playwright 从 skill 自身 `node_modules` 解析，不污染项目依赖）。

**Windows 导入路径注意**：Node ESM 不接受裸 `C:\...\lib.mjs` 作为 `import` 路径（会报 `ERR_UNSUPPORTED_ESM_URL_SCHEME`），
需使用 `file:///C:/.../scripts/lib.mjs`，或动态加载：

```js
import { pathToFileURL } from 'node:url';
const lib = await import(pathToFileURL('C:\\path\\to\\headless-browser-toolkit\\scripts\\lib.mjs').href);
const { launchBrowser } = lib;
```

---

## 1. 环境自检与安装

```bash
node scripts/check-env.mjs
```

- 纯无头验证只需 headless shell：`npx playwright install chromium --only-shell`（约 291MB）。
- 需要完整 Chromium（新无头模式/更多特性）：`npx playwright install chromium`（额外约 424MB）。
- Firefox / WebKit：`npx playwright install firefox webkit`（各自额外下载）。
- 缺系统库：仅 Linux/WSL 可能需要 `npx playwright install-deps chromium`（sudo/apt）；Windows/macOS 通常不需要。
- 中文字体（截图方块字）：Linux/WSL 缺少时执行 `sudo apt-get install -y fonts-noto-cjk`；
  Windows 通常自带微软雅黑/宋体，`check-env.mjs` 会检查 `%WINDIR%\Fonts` 常见中文字体；macOS 一般自带中文字体。
- 缓存（用户级，同用户跨项目共享；`PLAYWRIGHT_BROWSERS_PATH` 可覆盖，设置后只查该目录）：
  - Linux / WSL：`~/.cache/ms-playwright/`
  - Windows：`%LOCALAPPDATA%\ms-playwright`（通常是 `C:\Users\<用户名>\AppData\Local\ms-playwright`）
  - macOS：`~/Library/Caches/ms-playwright/`
- 清理缓存后按需重装：
  - Linux / WSL：`rm -rf ~/.cache/ms-playwright`
  - Windows（PowerShell）：`Remove-Item -Recurse -Force "$env:LOCALAPPDATA\ms-playwright"`
  - macOS：`rm -rf ~/Library/Caches/ms-playwright`
  其他工具不共享此缓存。CI/容器可用官方镜像 `mcr.microsoft.com/playwright`。
- Windows 与 WSL 的浏览器二进制缓存互不共享，两个环境需分别安装；`PLAYWRIGHT_BROWSERS_PATH` 不要混用不同平台的浏览器目录。
- 升级 Playwright 后 revision 可能变化：`npm update` 本身不下载浏览器；脚本会优先复用缓存中已有可执行文件。
  想更新浏览器时手动执行 install；想固定组合可把 `package.json` 的 `^1.66.0` 改为精确版本并运行 `npm install`。

---

## 2. 视口与设备

- 预设：`--viewport mobile`（390×844、dpr 2、hasTouch、isMobile、zh-CN、Asia/Shanghai）、
  `tablet`（820×1180）、`desktop`（1280×800）；或 `--viewport WxH` 自定义。
- 设备描述符：`--device "iPhone 13"` / `--device "Pixel 7"`（使用 Playwright 内置 `devices`，可覆盖 width/height/dsf）。
- 代码中：

```js
const { context, page } = await createPage(browser, {
  viewport: 'mobile',          // 或 device: 'iPhone 13'
  touch: true,                 // 强制触摸
  deviceScaleFactor: 2,
  locale: 'zh-CN', timezoneId: 'Asia/Shanghai', colorScheme: 'light',
  permissions: ['clipboard-read', 'clipboard-write'],
  storageState: '/path/state.json',
});
page.setDefaultTimeout(5000);
```

---

## 3. 登录态

```js
// 保存（登录后）
await context.storageState({ path: 'state.json' });

// 复用
const context = await browser.newContext({ storageState: 'state.json' });
```

CLI 脚本可直接传 `--storage-state state.json`（`shot` / `probe` / `userscript-check` 均支持）。
在项目脚本里用 lib：

```js
import { chromium, buildContextOptions } from '<skill>/scripts/lib.mjs';
const browser = await chromium.launch();
const context = await browser.newContext(
  buildContextOptions({ viewport: 'desktop', storageState: './state.json' })
);
```

长期登录 profile（持久化 user data dir）：

```js
const context = await chromium.launchPersistentContext('/tmp/pw-profile', {
  viewport: { width: 1280, height: 800 }, headless: true,
});
```

不要自动绕过登录、验证码、2FA、支付；Cloudflare/Google 常识别自动化浏览器（换 `channel: 'chrome'` 或持久化 profile 也不保证成功）。

---

## 4. 网络 mock / 离线 / HAR

```js
// 拦截并 mock
await page.route('**/api/user', (route) =>
  route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ name: 'Mia' }) })
);
await page.route('**/*.png', (route) => route.abort());
await page.goto(url, { waitUntil: 'networkidle' });
await page.unroute('**/api/user');

// 离线
await context.setOffline(true);
await context.setOffline(false);

// HAR 记录
const context = await browser.newContext({ recordHar: { path: 'net.har', content: 'embed' } });
await context.close();
```

---

## 5. 时间控制（Playwright 1.45+）

```js
await page.clock.install({ time: new Date('2026-01-01T09:00:00') });
await page.goto(url);
await page.clock.fastForward('30:00'); // 快进 30 分钟
await page.clock.runFor(1000);
await page.clock.pauseAt(new Date('2026-01-01T10:00:00'));
```

---

## 6. 下载 / 上传 / 弹窗 / 新标签页 / 剪贴板

```js
const [download] = await Promise.all([page.waitForEvent('download'), page.click('a.download')]);
await download.saveAs('/tmp/file.csv');

const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('input[type=file]')]);
await chooser.setFiles('/tmp/upload.txt');

page.once('dialog', (d) => d.accept('ok'));
await page.click('button.confirm');

const [popup] = await Promise.all([context.waitForEvent('page'), page.click('a[target=_blank]')]);
await popup.waitForLoadState();

await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'http://127.0.0.1:5173' });
const text = await page.evaluate(() => navigator.clipboard.readText());
```

---

## 7. Trace 与录屏（证据留存 / 远程查看）

```js
await context.tracing.start({ screenshots: true, snapshots: true, sources: true });
// ... 操作 ...
await context.tracing.startChunk(); // 如需分段
await context.tracing.stopChunk({ path: 'trace-part2.zip' });
await context.tracing.stop({ path: 'trace.zip' });

// 录屏
const context = await browser.newContext({ recordVideo: { dir: 'videos/', size: { width: 390, height: 844 } } });
// context.close() 后视频落盘
```

Windows 下 `serve-artifacts.mjs` / `show-trace` 可用 `Ctrl+C` 优雅退出；`Stop-Process` / `taskkill` / `SIGTERM` 属于强制终止，
不会执行脚本的 `shutdown()` 回调，但端口与进程会被系统释放，无残留。

查看 Trace（远程设备访问 WSL / Windows 主机端口）：

```bash
npx playwright show-trace --host 0.0.0.0 --port 9323 trace.zip
# 或直接解压 zip 读取资源
```

静态查看所有产物：

```bash
node scripts/serve-artifacts.mjs /tmp/headless-browser-toolkit --port 8765 --host 0.0.0.0
# Windows PowerShell 默认产物目录示例：$env:TEMP\headless-browser-toolkit
```

安全提示：artifact 可能含页面文本、URL query token、截图；注意脱敏与清理，不要暴露到公网。

---

## 8. 连接外部浏览器（CDP）

```js
const browser = await chromium.connectOverCDP('http://192.168.1.50:9222');
const context = browser.contexts()[0] || (await browser.newContext());
const page = context.pages()[0] || (await context.newPage());
```

Android Chrome：

```bash
adb forward tcp:9222 localabstract:chrome_devtools_remote
# 然后 connectOverCDP('http://127.0.0.1:9222')
```

**Via 不暴露 CDP，无法连接**；Cloudflare 等站点也可能拦截。

---

## 9. 油猴脚本测试细节

### 基本注入

- 本地 HTTP 服务：`startStaticServer(fixtureDir)` 使用 `127.0.0.1:0` 随机端口；不要用 `file://` 测 CSP。
- GM shim：`installGmShim(context, { cspFallback: false })` 必须在注入脚本前完成（`addInitScript`）。
- `@run-at document-idle`：`page.goto(fixture)` 后 `injectUserscriptSource(page, source)`（`addScriptTag`）。
- `@run-at document-start`：`await context.addInitScript({ content: source })` 后再 `goto`。
  `userscript-check.mjs --run-at document-start` 已处理。
- 调试钩子：如通过 `data-pt-open="1"` 把 closed Shadow DOM 切成 open，测试注入前设置属性：

```js
await page.evaluate(() => document.documentElement.setAttribute('data-pt-open', '1'));
```

### CSP 双场景

1. 场景 A：页面含 `<meta http-equiv="Content-Security-Policy" content="... style-src 'self'">`，
   验证 constructed stylesheet（`new CSSStyleSheet().replaceSync` + `adoptedStyleSheets`）能生效。
   可用 `templates/fixture-csp.html` 复制到夹具目录。
2. 场景 B：`--csp-fallback`（或 `installGmShim(context, { cspFallback: true })`）删除 `replaceSync`，
   强制脚本走 `<style>` 探针失败 → Light DOM + `GM_addStyle`（adoptedStyleSheets）降级路径。
3. `page.addScriptTag` 会把脚本执行期间探针 `<style>` 引起的 CSP 违规抛成 evaluation error，
   即使脚本已完整执行；`injectUserscriptSource` 默认仅在错误含 `Content Security Policy` 时忽略，
   然后用 `waitFor`/UI 断言确认脚本确实运行。
   同时 Chromium 会把该探针违规记录到 `diagnostics.consoleErrors`（通常 1 条，含 `Content Security Policy` 字样）；
   这是预期噪声，`pageErrors` 应为空，断言以 UI/样式状态与 `pageErrors` 为准。

### 触摸滚动与轻点

```js
const { context, page } = await createPage(browser, { viewport: 'mobile' });
// 开启 hasTouch 后：
await touchTap(page, x, y);                                // page.touchscreen.tap
await touchDrag(page, { from: { x: 200, y: 560 }, to: { x: 200, y: 380 }, steps: 8 });
```

- `touchDrag` 通过 CDP `Input.dispatchTouchEvent` 分步 `touchStart`/`touchMove`/`touchEnd`，默认每步 12ms、松手前停顿 120ms（避免惯性滚动）。
- 跨页导航或大面积 DOM 切换后立即合成触摸（`--tap` / `touchTap`）可能丢失首次点击；先等待目标可见或加 50–150ms settle（如 `--settle-ms 100`）。
- 内部滚动容器测试：先把容器滚到底/目标元素滚入可见区，或用元素可见区域中心点击；
  目标只露一小条时 `boundingBox()` 中心可能点到外部元素。
- 合成触摸没有真实物理特性；长按菜单、软键盘顶起视口、刘海/安全区仍需真机验证。

### 其他踩过的坑（来自 PocketDevTools 经验）

- 行内元素跨行时 `boundingBox()` / `getBoundingClientRect()` 是并集，会覆盖大片空白；点击测试应取 `getClientRects()` 中某一行的矩形。
- 定位器严格模式可能匹配隐藏的兜底弹窗按钮（同 class）；选择器限定在面板操作区（如 `.pt-actions .pt-btn--primary`）。
- 交互后若高亮/面板随状态变化，先关闭再进入下一步；断言失败会导致后续级联超时。
- Shadow DOM 中 UI 节点必须挂载在带 `.pt-ui` 类的根容器内，CSS 选择器 `.pt-ui .pt-xxx` 才匹配。
- 事件屏蔽：在 UI 根容器对冒泡阶段 pointer/click/touch/wheel 做 `stopPropagation`；
  页面在 `window`/`document` **捕获阶段**注册的监听仍可能收到（平台限制）。
- `pointerup` 里同步隐藏遮罩层会让随后合成的 `click` 落到页面按钮上；需在 `window` 捕获阶段吞掉
  （并放行自身 UI 宿主上的点击），或在 UI 根节点阻断冒泡。
- 测试用 `page.setDefaultTimeout(5000)`，避免默认 30s 超时拖慢定位问题。

---

## 10. 多浏览器

```js
import { loadPlaywright } from '<skill>/scripts/lib.mjs';
const { firefox, webkit } = await loadPlaywright();
const browser = await firefox.launch();   // 或 webkit.launch()
```

需先在 skill 目录执行 `npx playwright install firefox webkit`。Linux 上的 WebKit 只是近似 iOS Safari，不等同真机。
