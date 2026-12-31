# Headless Browser Toolkit

> [!WARNING]
> **本仓库已停止维护（Deprecated）**
>
> 本项目原以 OpenCode skill 形式提供，现已不再维护。后续能力将重构为 **OpenCode 插件（server plugin）** 并在新仓库继续开发：
>
> **<https://github.com/gozhuimeng/opencodeHeadlessBrowserToolkit>**

一个面向 WSL / Linux / Windows（macOS 亦可按平台缓存路径使用）的**无头 Chromium 工具包**，同时是 [OpenCode](https://opencode.ai/) skill：用于验证网页与油猴（userscript）脚本，无需桌面浏览器或图形界面。

仓库地址：<https://github.com/gozhuimeng/headless-browser-toolkit>

自带独立 Playwright 依赖，自动复用用户级 Chromium 缓存，支持截图、DOM/样式探测、控制台与网络错误摘要、GM API 模拟、CSP 降级、Shadow DOM 与触摸手势验证，并可将产物提供给手机等远程设备查看。

## 功能概览

- **页面截图**：视口 / 全页 / 元素 / 局部 clip，PNG / JPEG，移动端与设备预设。
- **页面探测**：执行 JS 求值，收集 `pageerror`、console error/warning、失败请求、HTTP 4xx/5xx 摘要与基础布局指标。
- **油猴脚本测试**：本地 HTTP 夹具服务、`GM_*` API shim（存储、剪贴板、菜单命令、样式注入）、`document-idle` / `document-start` 注入、CSP 降级路径、菜单触发与状态断言。
- **移动端触摸**：`hasTouch` 视口、轻点、基于 CDP 的分步触摸拖动（滑动页面/容器）。
- **产物服务**：内置静态文件服务（目录列表、Range 支持），方便远程设备查看截图、Trace zip、录屏视频与 JSON 产物。
- **环境自检**：检查 Node、Playwright、缓存浏览器、中文字体，并给出安装命令。
- **可复用库**：项目自己的测试可直接 `import` `scripts/lib.mjs` 扩展复杂断言。

## 目录结构

```text
.
├── SKILL.md                  # OpenCode skill 入口与使用说明
├── README.md
├── LICENSE                   # MIT
├── .gitignore
├── package.json              # 独立依赖（playwright ^1.66.0）
├── package-lock.json
├── scripts/
│   ├── lib.mjs               # 通用库：启动/视口/等待/诊断/截图/GM shim/静态服务/CDP 触摸
│   ├── shot.mjs              # 截图 + 指标
│   ├── probe.mjs             # 求值 + 控制台/错误/请求诊断
│   ├── userscript-check.mjs  # 油猴脚本测试脚手架（也可作为库导入）
│   ├── serve-artifacts.mjs   # 产物静态服务
│   └── check-env.mjs         # 环境自检
├── references/
│   ├── recipes.md            # 登录态、网络 mock、Trace、时钟、CDP 连接等配方
│   └── limitations.md        # 无头环境限制与常见误判
├── templates/
│   └── fixture-csp.html      # 严格 CSP 测试夹具模板
└── tests/
    └── smoke.mjs             # 自测
```

## 环境要求

- **Node.js 20+**（Playwright 1.66 要求 `node >= 20`，推荐使用当前 LTS）
- 无需在业务项目中安装 Playwright；本仓库有独立的 `package.json`
- Chromium 由 Playwright 下载到用户级缓存，不进入项目目录；脚本会自动探测并复用该缓存：
  - Linux / WSL：`~/.cache/ms-playwright/`
  - Windows：`%LOCALAPPDATA%\ms-playwright`（通常是 `C:\Users\<用户名>\AppData\Local\ms-playwright`）
  - macOS：`~/Library/Caches/ms-playwright/`
  - 任意平台均可用 `PLAYWRIGHT_BROWSERS_PATH` 覆盖缓存路径
- 中文字体：Linux / WSL 缺少时执行 `sudo apt-get install -y fonts-noto-cjk`（避免截图出现方块字）；
  Windows 通常自带微软雅黑 / 宋体，`check-env.mjs` 会自动检查 `%WINDIR%\Fonts` 中的常见中文字体

## 安装

```bash
git clone https://github.com/gozhuimeng/headless-browser-toolkit.git
cd headless-browser-toolkit
npm install
```

`npm install` 只安装 Playwright JS 包，**不会**下载浏览器。首次克隆或新设备上按需下载：

```bash
# 仅无头运行（约 291MB，足够本工具全部功能）
npx playwright install chromium --only-shell

# 需要完整 Chromium 时
npx playwright install chromium

# 缺系统库时（仅 Linux/WSL 可能需要，需要 sudo/apt；Windows/macOS 通常不需要）
npx playwright install-deps chromium
```

运行环境自检：

```bash
node scripts/check-env.mjs
```

已有 Chromium 缓存时无需重复下载；脚本会自动探测并复用当前平台缓存中的 headless shell / Chromium。

### Windows（PowerShell）说明

`git clone`、`npm install`、`npx playwright install chromium --only-shell` 与各 `node scripts/*.mjs` 命令在 Windows PowerShell / cmd 中同样可用：

```powershell
git clone https://github.com/gozhuimeng/headless-browser-toolkit.git
Set-Location headless-browser-toolkit
npm install
npx playwright install chromium --only-shell
node scripts/check-env.mjs
```

- Windows 不需要 `playwright install-deps`，也没有 `sudo apt-get` 字体安装步骤。
- 如果 PowerShell 执行策略拦截 `npm.ps1` / `npx.ps1`，可改用 `npm.cmd` / `npx.cmd`。
- `npx playwright install chromium --only-shell` 在 Windows 下载约 126 MiB（解压后约 292 MB）；Playwright 可能同时清理旧版 `chromium_headless_shell-*` 缓存（Playwright 自身行为）。
- **WSL 与 Windows 的浏览器缓存互不共享**：两个环境需各自执行 `npm install` 和 `npx playwright install chromium --only-shell`；不要把 `PLAYWRIGHT_BROWSERS_PATH` 指向包含另一种平台浏览器二进制的目录。
- 在 Windows 项目测试代码中复用 `scripts/lib.mjs` 时，Node ESM 需使用 `file:///C:/...` 或 `pathToFileURL(...).href` 作为 import 路径（裸 `C:\...` 会报 `ERR_UNSUPPORTED_ESM_URL_SCHEME`），详见 `SKILL.md` 复用示例。
- 下文 bash 示例中的 `\` 续行在 PowerShell 中可改为单行或使用反引号 `` ` `` 续行；`/tmp/...` 可替换为 `$env:TEMP\...` 等可写路径。

## 作为 OpenCode Skill 使用

将本仓库放入 OpenCode 的 skill 目录即可被自动发现。目录名即 skill ID，建议固定为 `headless-browser-toolkit`。

### 全局使用（所有项目可用）

```bash
mkdir -p ~/.config/opencode/skills
git clone https://github.com/gozhuimeng/headless-browser-toolkit.git \
  ~/.config/opencode/skills/headless-browser-toolkit

cd ~/.config/opencode/skills/headless-browser-toolkit
npm install
npx playwright install chromium --only-shell   # 如果缓存中还没有浏览器
```

### 项目内使用（仅当前项目可用）

```bash
mkdir -p .opencode/skills
git clone https://github.com/gozhuimeng/headless-browser-toolkit.git \
  .opencode/skills/headless-browser-toolkit

cd .opencode/skills/headless-browser-toolkit
npm install
npx playwright install chromium --only-shell   # 如果缓存中还没有浏览器
```

Windows（PowerShell）全局安装示例（输出路径以你的 OpenCode 全局 skills 目录为准）：

```powershell
New-Item -ItemType Directory -Force "$HOME\.config\opencode\skills" | Out-Null
git clone https://github.com/gozhuimeng/headless-browser-toolkit.git "$HOME\.config\opencode\skills\headless-browser-toolkit"
Set-Location "$HOME\.config\opencode\skills\headless-browser-toolkit"
npm install
npx playwright install chromium --only-shell
```

安装后 OpenCode 会加载 `SKILL.md` 作为该 skill 的使用入口，其中包含决策流程、命令速查、输出约定和库复用示例。更新 skill：

```bash
cd ~/.config/opencode/skills/headless-browser-toolkit   # 或项目内对应路径
git pull
npm install
```

## 快速上手

以下命令在仓库（或 skill）目录执行；每个脚本都支持 `--help` 查看完整参数。示例按 bash 语法书写，Windows PowerShell 可参见上方“Windows（PowerShell）说明”。

### 1. 截图与页面指标

```bash
# 本地 HTML 全页截图（移动端视口，将 ./demo.html 换成实际文件）
node scripts/shot.mjs ./demo.html --viewport mobile --full-page --out /tmp/demo-shot

# URL 元素截图（JPEG）+ 等待选择器 + 求值
node scripts/shot.mjs http://127.0.0.1:5173/ --wait-for "#app" --selector ".card" \
  --type jpeg --quality 80 --expr "document.querySelector('h1')?.textContent"
```

### 2. 探测页面与错误

```bash
node scripts/probe.mjs http://127.0.0.1:5173/ --wait-for "#app" \
  --expr "({ title: document.title, buttons: [...document.querySelectorAll('button')].map(b => b.textContent.trim()) })" \
  --screenshot
```

输出包含 `value`、`metrics` 与 `diagnostics`（`pageErrors`、`consoleErrors`、`consoleWarnings`、`failedRequests`、`httpErrors`）；大结果会自动截断并写入 `value.json`。

### 3. 测试油猴脚本

```bash
node scripts/userscript-check.mjs \
  --script ./dist/my.user.js \
  --fixture ./tests/fixtures --page /basic.html \
  --viewport mobile --wait-for ".my-fab" \
  --expr "({ clip: window.__gmClipboard, menu: window.__gmMenu.map(m => m.name) })"
```

CSP 降级与触摸手势：

```bash
# 严格 CSP 夹具可复制 templates/fixture-csp.html 到你的 fixtures 目录
node scripts/userscript-check.mjs --script ./dist/my.user.js \
  --fixture ./tests/fixtures --page /csp.html --csp-fallback \
  --wait-for ".my-ui" --screenshot

node scripts/userscript-check.mjs --script ./dist/my.user.js \
  --fixture ./tests/fixtures --page /basic.html --viewport mobile \
  --tap 350,700 --touch-drag 200,560,200,380
```

### 4. 远程查看产物

```bash
node scripts/serve-artifacts.mjs /tmp/headless-browser-toolkit --port 8765 --host 0.0.0.0
# 仅本机查看时使用：--host 127.0.0.1
```

启动后输出本地与局域网 URL，其他设备可浏览产物目录、查看截图与视频（支持 Range）。产物可能包含页面文本、带 token 的 URL 与截图，仅在可信网络使用，不要暴露到公网。

## 输出与约定

- stdout 输出单个 JSON；成功 `ok:true`，失败 `{ ok:false, error, code:'EUSAGE'|'EFAIL' }`。
- 退出码：`0` 成功；`1` 运行失败；`2` 参数/用法错误；`124` 超过 `--timeout` 被 watchdog 终止。
- 默认产物目录：系统临时目录下的 `headless-browser-toolkit/<prefix>-<timestamp>-<pid>/`（Linux / WSL 为 `/tmp/headless-browser-toolkit/`，Windows 为 `%TEMP%\headless-browser-toolkit\`）；`--out DIR` 可指定项目内（如 `.artifacts/`）或其他位置。
- 浏览器复用：自动探测当前平台 Playwright 缓存中已有的 headless shell / Chromium 并通过 `executablePath` 复用，升级 Playwright 包通常不会触发重新下载。
- 可用环境变量：
  - `HBT_EXECUTABLE`：指定浏览器可执行文件（等价于 `--executable`）
  - `HBT_ARTIFACT_ROOT`：覆盖默认产物根目录
  - `PLAYWRIGHT_BROWSERS_PATH`：Playwright 浏览器缓存路径（覆盖当前平台默认缓存位置，且设置后只在该目录查找）

## 自测

```bash
npm run self-check
```

覆盖环境自检、截图、页面探测、GM shim 与菜单/剪贴板、CSP 降级、触摸轻点与 CDP 滑动、产物服务与 Range、错误退出码与超时、跨平台缓存路径、Windows 字体检测与旧版 headless-shell 文件名、相对产物根目录解析、空缓存隔离、watchdog 超时/启动失败临时目录清理等 18 项用例。

## 文档

| 文件 | 内容 |
| --- | --- |
| [`SKILL.md`](./SKILL.md) | skill 入口：何时使用、决策流程、命令速查、库复用示例、输出约定 |
| [`references/recipes.md`](./references/recipes.md) | 配方：登录态、网络 mock、Trace/录屏、时钟控制、下载上传、CDP 连接、油猴测试细节 |
| [`references/limitations.md`](./references/limitations.md) | 无头环境限制、真机差异与常见误判 |
| [`templates/fixture-csp.html`](./templates/fixture-csp.html) | 严格 CSP 测试夹具模板 |

## 限制

无头 Chromium 无法替代真机 Android WebView / Via 的完整行为（脚本注入与 CSP 绕过、真实剪贴板、安全区、输入法、真实触摸惯性等），也不能自动绕过登录/验证码/反爬。详情见 [`references/limitations.md`](./references/limitations.md)。

## License

[MIT](./LICENSE) © 2026 Zephyr.M.

---

由 deepseek-v4.1-flash 完成整理
