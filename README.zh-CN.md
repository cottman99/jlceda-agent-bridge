# JLCEDA Agent Bridge（嘉立创 EDA 专业版 AI 桥接与 Copy for AI 扩展）

<p align="center">
  <strong>在嘉立创 EDA 专业版中选中器件、走线、差分对或立创商城料号，一键 <em>Copy for AI</em>：既可生成超短 <code>eda://c/…</code> 胶囊直接粘贴为 Codex 卡片 / DeepSeek Harness 蓝色标签，也可零依赖输出紧凑语义上下文直接贴给任意大模型。</strong>
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong> ·
  <a href="docs/CAPABILITY_MATRIX.md">能力与版本边界矩阵</a> ·
  <a href="https://github.com/cottman99/eda-bridge-runtime">EDA Bridge Runtime</a> ·
  <a href="LICENSE">MIT License</a>
</p>

**JLCEDA Agent Bridge (`v0.6.0a4`)** 是 **[EDA Bridge Runtime](https://github.com/cottman99/eda-bridge-runtime)** Protocol v2 生态的第 4 个官方伴生桥接器——与 **Cadence Virtuoso（芯片）**、**Keysight ADS（射频电路）**、**Ansys HFSS（3D 电磁）** 一起，补齐从芯片到量产 PCB 的完整人机协同闭环。

仓库包含两部分：

1. **双模嘉立创 EDA 专业版扩展包（`extension/` → `.eext`）** — 基于最新 **`@jlceda/pro-api-types@^0.4.33`**
   - **独立零依赖模式（默认，0 外部交互权限，开箱即用）**：在原理图、PCB、符号/封装编辑器或底部立创器件库中选中目标 → 按 **`Ctrl+Shift+C`** 或点击无遮罩悬浮 **Copy for AI Mini-HUD** → 立刻复制 `< 350 tokens` 紧凑工程语义块，贴入 DeepSeek / ChatGPT / Claude / Codex / 豆包秒懂。
   - **高阶连接模式（接入 `eda-bridge-runtime`）**：一键将 `eda.context-ref/v1` 推送至本机 `eda-bridge-runtime`（`POST /v1/contexts` + `copy_to_clipboard: true`），由 Runtime 直接写入双格式剪贴板（**Codex Desktop / VS Code 原生可点击卡片 + DeepSeek Harness 蓝色胶囊 + 11 款客户端实时 MCP Resources**）。
   - **现网 V4.1.126+ 立即可用 + EDA v5 46 个原生右键按需解锁**：在当前正式版 **V4.1.126** 上通过快捷键、悬浮 HUD、顶部菜单与可选底部库右键即刻工作；在扩展设置开启自动注册右键后，升级到 **EDA v5** 可按需向 **24 个原理图右键菜单 + 15 个 PCB 右键菜单 + 7 个底部库右键菜单** 注入 `Copy for AI`。
   - **AI → 画布反向标注（`SYS_ExternalApi`）**：注册 `jlcedaCopyForAi.highlight` / `locate` / `clearMarkers`，支持 AI 分析完问题后通过 `generateIndicatorMarkers` 与 `doCrossProbeSelect` 直接在画布上圈出问题引脚或违规坐标。

2. **Protocol v2 Python 桥接服务（`src/jlceda_agent_bridge/`）**
   - 完整实现 `eda-bridge-runtime` 的 **13 个标准 Protocol v2 操作**，封装嘉立创官方内置 `lceda-pro` CLI。
   - 内置基于 `lceda-pro doc api` / `doc format` 的本地 API 文档检索引擎（带磁盘 JSON 索引缓存）。
   - 支持隔离副本无头检查（`eda.copy_solve`，自动拷贝 `.eprj3`/`.eprj` 后用 `lceda-pro open --headless` 跑 DRC/叠层/概览验证）。
   - `copy_solve` 传入 `code` 时默认执行 `eval_js`，显式指定其他任务会报错。`max_runtime_seconds` 透传到 CLI 超时（invoke 保留 10 秒传输宽限）；无法可靠监控心跳，因此传入 `stall_timeout_seconds` 会在结果中明确警告未启用。
   - 原位编辑拒绝 `branch_name`，程序化回滚返回 `unsupported_operation`。编辑回执统一包含 `save_policy`、`source_disk_state`、`target_dirty` 和 `save_result`；`auto_save` 不触发尚未验证的工程级保存，返回 `not_saved` 及原因。任意 JS 可自行保存，其磁盘状态记为 `unknown`；执行失败在错误 evidence 中标记 `partial_mutation_possible`。
   - CLI 使用运行时托管的进程树终止和取消轮询；终止 CLI 不代表已发送到编辑器的修改被撤销。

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
