# 局限与常见误判

无头 Chromium 很强，但有明确边界。下结论前对照本文，避免把“模拟通过”当成“真机没问题”。

---

## 1. 无头浏览器 ≠ 真机 Android WebView / Via

以下只能真机验收，或只能把无头结果当作参考：

- **Via 的脚本注入机制与 CSP 绕过**：真实 Via 对 `@grant GM_addStyle`、`GM_setClipboard`、样式注入、
  CSP 页面下的特权行为可能与 shim 有差异。
- **`GM_setClipboard` 实际行为**：无头里用 `window.__gmClipboard` 记录；真机的系统剪贴板、权限、
  toast 提示、Android 剪贴板限制不同。
- **Via 菜单 / 工具栏 / 返回键 / 手势导航**、脚本管理器界面交互。
- **安全区 / 刘海 / 状态栏 / 浏览器底部工具栏**导致的实际可视高度与 safe-area-inset。
- **字体缩放 / 系统字体 / 输入法**、软键盘顶起视口、长按选词、系统分享。
- **真实触摸物理特性**：惯性滚动、边缘回弹、多指手势、长按菜单；CDP 合成触摸没有这些。
- **真机 WebView 内核对 CSS/JS 新特性的支持滞后**，桌面 Chromium 支持不代表手机 WebView 支持。

## 2. 无头环境自身限制

- **中文字体缺失**：Linux/WSL 里若没装 `fonts-noto-cjk`，截图会显示方块/回退字体；Windows 通常自带微软雅黑/宋体，
  但极简系统镜像可能缺少中文字体。注意 `getComputedStyle().fontFamily` 仍返回声明值，但实际渲染字体可能不同
  （曾见到 Arial 回退）。用 `node scripts/check-env.mjs` 检查；Linux/WSL 可执行 `sudo apt-get install -y fonts-noto-cjk`。
- **WebGL 软渲染慢**：依赖 GPU 的 3D/Canvas 页面可能很慢或结果与真机不同。
- **无 Widevine 等专有编解码器**：受 DRM 保护的音视频站点受限；个别格式解码能力也与真机不同。
- **headless shell vs 完整 Chromium**：默认 headless 使用 `chromium_headless_shell`；需要新无头模式或某些特性时
  用完整 Chromium 或系统 Chrome。
- **不同版本组合**：Playwright 官方只保证与其固定 revision 的浏览器匹配。本 skill 为复用缓存可能用
  `executablePath` 指向稍旧/稍新的已缓存浏览器，实际通常可用，但若遇到协议/特性不兼容，需安装匹配浏览器或更换 `--executable`。
- **多浏览器**：Firefox/WebKit 需单独安装；Linux 上的 WebKit 仅近似 iOS Safari。

## 3. 登录 / 验证码 / 反爬

- 登录、验证码、2FA、支付等**不要尝试自动绕过**。
- Cloudflare、Google 等站点常识别自动化浏览器；换 `channel: 'chrome'`、持久化 profile、改 UA 都不保证成功。
- 需要登录态时让用户自己完成登录后保存 `storageState` 或使用持久化 profile，但这仍可能被反爬拦截。
- **Via 不暴露 CDP**，不能通过 `connectOverCDP` 控制真机 Via；Android Chrome 可经 `adb forward` 连接。

## 4. 网络与环境差异

- WSL 访问公网可能依赖代理/地域，和真机网络环境不同。
- WSL 访问 Windows 宿主服务、把端口/artifact 暴露给局域网设备，可能需要 WSL 网络模式（NAT vs mirrored）
  与 Windows 防火墙额外放行。
- Windows 原生运行时首次监听 `0.0.0.0`（如 `serve-artifacts.mjs` 或 `show-trace --host 0.0.0.0`）可能触发 Windows 防火墙
  放行提示；仅在可信局域网放行，不要暴露到公网。Windows 下 `Stop-Process` / `taskkill` / `SIGTERM` 为强制终止，
  `serve-artifacts.mjs` 的优雅关闭回调只在 `Ctrl+C`（`SIGINT`/`SIGBREAK`）时执行，强制终止由系统释放端口，不留进程。
- WSL 与 Windows 原生环境的浏览器缓存互不共享（Linux 与 Windows 二进制不同）；`playwright show-trace` / `adb` 等命令需在对应环境执行。
- 不要把远程调试端口（9222 等）或 artifact 服务暴露到公网。
- 本地静态服务只能监听本机或局域网；跨设备访问需用主机 IP / 端口转发，并注意防火墙。

## 5. 页面/脚本行为差异导致的误判

- **closed shadow root 不可穿透**：Playwright 定位器只能穿透 open shadow root；测试时需被测脚本 opt-in
  调试钩子临时改 open，正式环境保持 closed。
- **`window`/`document` 捕获阶段监听**：UI 根容器只能阻断冒泡阶段事件；页面在捕获阶段注册的监听仍可能收到
  UI 操作（平台限制）。
- **行内元素跨行**：`boundingBox()` 是并集，点击中心可能落在空白或错误元素；用 `getClientRects()` 逐行矩形。
- **隐藏的兜底元素**：严格模式定位器可能匹配隐藏的同名按钮，导致误点或超时；限定作用域。
- **`pointerup` 后合成 `click`**：遮罩层同步隐藏后，浏览器合成的 `click` 可能落到页面底层按钮；
  需捕获阶段拦截或阻断冒泡。
- **CSP 测试**：必须用 http 静态服务（`127.0.0.1`），`file://` 下 CSP `'self'` 等语义不真实；
  探针 `<style>` 被拦截会被 `addScriptTag` 抛成 evaluation error，虽然脚本可能已执行成功，需等待 UI/状态确认。
- **动画/过渡**：截图默认 `animations: 'disabled'`；若页面逻辑依赖动画事件，结果可能不同。
- **时间/时区/locale**：默认 `zh-CN`、`Asia/Shanghai`、`light`；不同 locale 的换行、字体、排序会变。

## 6. 资源与稳定性

- 每个 Chromium 实例约 **200–400MB 内存**；用完务必关闭 context/browser，避免僵尸进程。
- 页面可能永久等待（长连接、轮询、未完成导航）；所有命令有 `--timeout` watchdog（默认 30s，超时退出码 124），
  页面操作默认 5s、导航不超过 20s；必要时显式调大。
- 不要倾倒整页 HTML / 全部日志 / base64 图片；使用结构化摘要 + 按需截图/`--expr` 裁剪字段，节省 token。
- artifact 中可能包含页面文本、URL（query 中可能有 token）与截图；注意脱敏与清理策略。
- 模型/客户端能否直接读取 PNG 取决于其是否支持图片输入；不支持时依赖 JSON 摘要或让用户查看 artifact 服务。

## 7. 能力定位提醒

无头浏览器适合：DOM/样式/布局断言、交互回归、油猴脚本逻辑与 CSP/Shadow DOM/触摸模拟、截图与证据留存。
不适合单独作为最终结论：真机 WebView、真实触摸体验、系统级行为、需要登录/验证码的真实站点流程。
