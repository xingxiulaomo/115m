# 115m 项目规则

> 只适配 115 网盘**新版页面**。旧版（legacy）驱动与入口已整体移除，不再维护。

## 一、架构与边界

1. **单一驱动**：页面驱动只有新版一套（`src/content/modern/**`），另有配套的 `src/content/viewer/**`（图片查看器）与 `src/content/ui/**`（设置弹窗）。不再提供旧版驱动，也不为新旧兼容做任何分支。
2. **分层边界（ESLint 硬约束）**：`src/player`、`src/shared`、`src/lib`、`src/platform` 等共享底座**不得 import 任何页面驱动或入口**；确需能力时改为参数或依赖注入。
3. **底座只做加法**：共享底座的改动默认保持向后兼容，不影响既有调用方。

## 二、开发分工与命令

1. **标准原生命令**：日常开发构建走 `pnpm build`（直出 `dist/chrome-mv3`），测试走 `pnpm test` / `pnpm check`，本地热更新走 `pnpm dev`。
2. **人机验证分工**：
   - AI 负责编码、单测自证与构建（`pnpm build`）。
   - **严禁 AI 调用任何扩展重载/安装 API**（如 `reload_extension`、`install_extension` 或操作 Service Worker），避免触发 Chrome 会话降级导致关机/重启后扩展丢失。
   - 构建完成后，由用户在浏览器中手动重载扩展或按 F5 刷新页面；若需频繁联调，由用户自行按需启动 `pnpm dev`。
   - 用户负责在浏览器中人测真实视觉与交互效果。

## 三、浏览器调试防风控

AI 使用 `chrome-devtools` 连接真实 115 页面时，必须保护用户真实账号安全：
1. **调试宿主**：连接用户当前实际使用的 chrome-debugging 实例即可，端口以实际为准，不写死。
2. **只读优先**：优先读取现有 DOM 与日志推断，严禁机器式频繁刷新页面。
3. **严禁高频操作**：禁止任何高频连击、高频拖拽或批量请求；风控敏感操作一律由用户人测。

## 四、文档与发版

1. **文档规范**：代码实现与逻辑直接写在代码注释中，不额外维护外部技术档案。文档以 `README.md` 为准。
2. **发版发布**：只走 GitHub。用户明确说发版时执行：

   ```bash
   pnpm ship && pnpm zip
   gh release create vX.Y.Z release/115m-vX.Y.Z.zip --title "vX.Y.Z" --notes-file <说明>
   ```

   不再发到 Telegram 群。
