# JLCEDA Agent Bridge（嘉立创 EDA 专业版 AI 桥接与 Copy for AI 扩展）

<p align="center">
  <strong>在嘉立创 EDA 专业版中选中器件、走线、差分对或立创商城料号，一键 <em>Copy for AI</em>：既可生成超短 <code>eda://c/…</code> 胶囊直接粘贴为 Codex 卡片 / DeepSeek Harness 蓝色标签，也可零依赖输出紧凑语义上下文直接贴给任意大模型。</strong>
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong> ·
  <a href="https://github.com/cottman99/eda-bridge-runtime">EDA Bridge Runtime</a> ·
  <a href="LICENSE">MIT License</a>
</p>

**JLCEDA Agent Bridge (`v0.6.0a1`)** 是 **[EDA Bridge Runtime](https://github.com/cottman99/eda-bridge-runtime)** Protocol v2 生态的第 4 个官方伴生桥接器——与 **Cadence Virtuoso（芯片）**、**Keysight ADS（射频电路）**、**Ansys HFSS（3D 电磁）** 一起，补齐从芯片到量产 PCB 的完整人机协同闭环。

仓库包含两部分：

1. **双模嘉立创 EDA 专业版扩展包（`extension/` → `.eext`）** — 基于最新 **`@jlceda/pro-api-types@^0.4.33`**
   - **独立零依赖模式（默认，0 外部交互权限，开箱即用）**：在原理图、PCB、符号/封装编辑器或底部立创器件库中选中目标 → 按 **`Ctrl+Shift+C`** 或点击无遮罩悬浮 **Copy for AI Mini-HUD** → 立刻复制 `< 350 tokens` 紧凑工程语义块，贴入 DeepSeek / ChatGPT / Claude / Codex / 豆包秒懂。
   - **高阶连接模式（接入 `eda-bridge-runtime`）**：一键将 `eda.context-ref/v1` 推送至本机 `eda-bridge-runtime`（`POST /v1/contexts` + `copy_to_clipboard: true`），由 Runtime 直接写入双格式剪贴板（**Codex Desktop / VS Code 原生可点击卡片 + DeepSeek Harness 蓝色胶囊 + 11 款客户端实时 MCP Resources**）。
   - **现网 V4.1.126+ 立即可用 + EDA v5 Day-0 自动解锁 46 个原生右键**：在当前正式版 **V4.1.126** 上通过快捷键、悬浮 HUD、顶部菜单与可选底部库右键即刻工作；启动时自动进行运行态特性探测，一旦升级到 **EDA v5** 自动向 **24 个原理图右键菜单 + 15 个 PCB 右键菜单 + 7 个底部库右键菜单** 注入 `Copy for AI`。
   - **AI → 画布反向标注（`SYS_ExternalApi`）**：注册 `jlcedaCopyForAi.highlight` / `locate` / `clearMarkers`，支持 AI 分析完问题后通过 `generateIndicatorMarkers` 与 `doCrossProbeSelect` 直接在画布上圈出问题引脚或违规坐标。

2. **Protocol v2 Python 桥接服务（`src/jlceda_agent_bridge/`）**
   - 完整实现 `eda-bridge-runtime` 的 **13 个标准 Protocol v2 操作**，封装嘉立创官方内置 `lceda-pro` CLI。
   - 内置基于 `lceda-pro doc api` / `doc format` 的本地 API 文档检索引擎（带磁盘 JSON 索引缓存）。
   - 支持隔离副本无头检查（`eda.copy_solve`，自动拷贝 `.eprj3`/`.eprj` 后用 `lceda-pro open --headless` 跑 DRC/叠层/概览验证）。

---

## 快速上手

### 1. 安装 Python Bridge 并接入 `eda-bridge-runtime`

```bash
pip install -e .
jlceda-agent --pretty doctor
eda-runtime connect --local
```

### 2. 编译并安装 `.eext` 扩展（支持 `V4.1.126+`）

```bash
cd extension
npm install
npm test
npm run build
```

生成的扩展包位于 `extension/build/jlceda-copy-for-ai-0.6.0.eext`：
1. 打开 **嘉立创 EDA 专业版（推荐最新正式版 `V4.1.126+`）** → **高级 → 扩展管理器 → 导入本地扩展**，选择生成的 `.eext` 文件。
2. **独立模式零配置可用**：选中器件/走线/库行后按 **`Ctrl+Shift+C`** 或打开顶部菜单的 **Copy for AI 悬浮胶囊**。
3. **开启连接模式（`eda://c/<id>` 卡片）与原生右键菜单**：在扩展管理器中开启本扩展的 **「外部交互」** 权限，在悬浮胶囊的设置中填入 `eda-runtime serve` 地址与 Token 即可。
