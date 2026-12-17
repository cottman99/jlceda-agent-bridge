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

**JLCEDA Agent Bridge (`v0.6.0a7.post2`)** 是 **[EDA Bridge Runtime](https://github.com/cottman99/eda-bridge-runtime)** Protocol v2 生态的第 4 个官方伴生桥接器——与 **Cadence Virtuoso（芯片）**、**Keysight ADS（射频电路）**、**Ansys HFSS（3D 电磁）** 一起，补齐从芯片到量产 PCB 的完整人机协同闭环。

仓库包含两部分：

1. **双模嘉立创 EDA 专业版扩展包（`extension/` → `.eext`）** — 基于最新 **`@jlceda/pro-api-types@^0.4.33`**
   - **独立零依赖模式（默认，0 外部交互权限，开箱即用）**：在原理图、PCB、符号/封装编辑器或底部立创器件库中选中目标 → 按 **`Ctrl+Shift+C`** 或点击无遮罩悬浮 **Copy for AI Mini-HUD** → 立刻复制 `< 350 tokens` 紧凑工程语义块，贴入 DeepSeek / ChatGPT / Claude / Codex / 豆包秒懂。
   - **连接模式**由本机 Runtime 写入资源引用和 Markdown 链接。首次使用请按[快速上手](#快速上手)配对。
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

**Windows · 嘉立创 EDA 专业版 4.1.126 · Codex Desktop**

在画布上选中器件，按 **Ctrl+Shift+C** 或点顶部 **Copy for AI → Copy for AI (当前选区)**，再到 Codex Desktop 输入框按 **Ctrl+V**。首次安装请完成下面的配对。单独导入扩展默认仅复制文本。

[60 秒演示](https://github.com/cottman99/eda-bridge-runtime/blob/main/README.zh-CN.md) 中的嘉立创已配对。AI 仅凭 U1 选区内的网络表核对 FSMC 信号命名。不同客户端可能显示为卡片或链接。

### 1. 安装配套文件

准备 Python 3.10 或更新版本、嘉立创专业版桌面客户端及其 CLI、Codex Desktop。用同一 Windows 账户运行，保持两端的临时目录一致。先打开一个嘉立创工程，只保留一个编辑器窗口。下载 [Windows 配套包](https://github.com/cottman99/jlceda-agent-bridge/releases/download/v0.6.0a7.post2/jlceda-codex-windows-0.6.0a7.post2.zip) 并解压。在解压目录打开 PowerShell，执行以下命令。安装命令会启用扩展、顶部菜单和外部交互权限，供扩展读取本机配对文件并向本机服务发送选区。

```powershell
$dir = Join-Path $HOME ".jlceda-codex"
py -3 -m venv $dir
$agent = Join-Path $dir "Scripts\jlceda-agent.exe"
& "$dir\Scripts\python.exe" -m pip install --no-index --find-links . "jlceda-agent-bridge==0.6.0a7.post2" "eda-bridge-runtime==0.6.0a7.post1"
& $agent extension install --eext .\jlceda-copy-for-ai-0.6.5.eext
& $agent codex --show-path
```

检查安装输出中的 `ok` 和 `script_loaded`，两项均应为 `true`。若脚本尚未加载，重新打开工程，运行 `& $agent extension status`。看到顶部 **Copy for AI** 菜单后再配对。

记下最后一行输出的**文件路径**。首次启动服务后才会生成文件。文件内含访问令牌，请勿分享。

### 2. 连接 Codex，二选一

- **首次使用 EDA Bridge**。在上面的 PowerShell 中运行 `codex mcp add eda-bridge-runtime -- "$agent" codex`。完全退出并重新启动 Codex Desktop，打开本地对话。服务随 Codex 启动。如果没有 codex 命令，在 Codex 的 MCP 设置中添加同名 STDIO 服务，命令填 `$agent` 输出的完整路径，参数填 `codex`。
- **已启用同名 MCP 或插件**。保留原配置，在上面的窗口执行 `& $agent codex --sidecar`，使用期间保持运行。下次使用时运行 `& "$HOME\.jlceda-codex\Scripts\jlceda-agent.exe" codex --sidecar`。两端使用同一个 Runtime 目录。若曾自定义 `EDA_RUNTIME_HOME`，请保持一致。

### 3. 配对一次，验证同一张卡片

1. 嘉立创顶部 **Copy for AI → 设置 / 连接 EDA Bridge Runtime**，输出模式选 **Connected 胶囊模式**。在 **Codex 配对文件** 中填入第 1 步输出的绝对路径。点击 **测试连接**，成功后点 **保存设置** 并关闭面板。
2. 在 PCB 上选中一个器件，点 **Copy for AI → Copy for AI (当前选区)**。看到“已复制”并核对位号。到 Codex Desktop 的本地对话按 **Ctrl+V**，确认位号被识别为一个整体的资源引用。不同版本可能显示成蓝色行内标签或圆角胶囊。
3. 随胶囊发送“只读这张卡片，列出器件位号、对象 ID 和坐标，缺失项标为未知”。核对返回值与刚才的选区。只看到链接或文本，或 AI 无法读取该资源，都表示验证尚未通过。

**排查**　出现“未复制卡片”时请勿粘贴旧内容。先检查服务、扩展外部交互权限及配对路径。HTTP 400 常见于旧服务，请同时升级接收端和扩展。只有文本时检查 Connected 模式、MCP 名称 `eda-bridge-runtime` 和本地对话，使用普通粘贴。不要用只粘贴文本的快捷键。
