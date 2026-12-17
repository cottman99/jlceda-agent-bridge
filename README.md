# JLCEDA Agent Bridge

<p align="center">
  <strong>Click <em>Copy for AI</em> inside JLCEDA Pro / EasyEDA Pro (嘉立创 EDA 专业版). Paste one short <code>eda://c/…</code> link into Codex, DeepSeek Harness, Claude, or any AI agent—or copy a zero-dependency semantic block straight from <code>jlc-ext.com</code>.</strong>
</p>

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a> ·
  <a href="docs/CAPABILITY_MATRIX.md">Capability Matrix</a> ·
  <a href="https://github.com/cottman99/eda-bridge-runtime">EDA Bridge Runtime</a> ·
  <a href="LICENSE">MIT License</a>
</p>

**JLCEDA Agent Bridge (`v0.6.0a7.post2`)** is the 4th companion vendor bridge in the **[EDA Bridge Runtime](https://github.com/cottman99/eda-bridge-runtime)** Protocol v2 ecosystem—completing the silicon-to-board stack alongside **Cadence Virtuoso**, **Keysight ADS**, and **Ansys HFSS**.

It ships two tightly integrated pieces in one repository:

1. **Dual-Mode JLCEDA Pro `.eext` Extension (`extension/`)** — built against **`@jlceda/pro-api-types@^0.4.33`**
   - **Standalone Mode (Zero External Permission, Zero Local Backend)**: Select components, pins, wires, PCB tracks, vias, differential pairs, or LCSC library rows → press **`Ctrl+Shift+C`** or click the modeless **Copy for AI Mini-HUD** → copies a compact `< 350 token` semantic context block ready for DeepSeek, ChatGPT, Claude, Codex, or Doubao.
   - **Connected mode** writes a resource mention and a Markdown link to the Windows clipboard. See [Codex setup](#quick-start).
   - **V4.1.126+ Ready + Day-0 EDA v5 Auto-Unlock**: Works today on official **V4.1.126** via `Ctrl+Shift+C`, modeless Mini-HUD, top header menus, and opt-in bottom-library right-click (`sys_RightClickMenu.changeMenu`), and automatically activates **46 native right-click hooks** (`24` schematic + `15` PCB + `7` bottom library) the instant it runs on **EDA v5** (`SCH_RightClickMenu` / `PCB_RightClickMenu` / `SYS_RightClickMenu.insertMenuItem`).
   - **Reverse AI → Canvas Highlighting (`SYS_ExternalApi`)**: Exposes `jlcedaCopyForAi.highlight`, `locate`, and `clearMarkers` (`dmt_EditorControl.generateIndicatorMarkers` + `doCrossProbeSelect`) so AI agents can visually circle findings back on your schematic or PCB.

2. **Protocol v2 Python Bridge (`src/jlceda_agent_bridge/`)**
   - Routes all **13 canonical Protocol v2 operations** through the official `lceda-pro` built-in CLI; `eda.rollback` explicitly returns `unsupported_operation` because in-place programmatic rollback is retired.
   - Zero-dependency local documentation search backed by `lceda-pro doc api` and `lceda-pro doc format` with disk JSON index caching.
   - Isolated headless copy-solve (`eda.copy_solve`) for non-destructive DRC/ERC/stackup verification on `.eprj3` / `.eprj` projects.
   - Copy-solve defaults to `eval_js` when `code` is supplied; a conflicting explicit task is rejected. `max_runtime_seconds` reaches the CLI timeout (invoke retains its 10-second transport allowance). `stall_timeout_seconds` produces a result warning because reliable solver heartbeats are unavailable.
   - Live edits reject `branch_name` and report `save_policy`, `source_disk_state`, `target_dirty`, and `save_result`. `auto_save` returns `not_saved` with a warning: project-wide saving has not been verified. Arbitrary JS may itself save; its disk state is `unknown`. Execution failures report `partial_mutation_possible` in error evidence.
   - CLI processes use runtime-owned process-tree cleanup and cancellation polling. Cancelling the CLI does not establish that edits already sent to the editor were undone.

---

## High-Value `Copy for AI` Context Surfaces

| Surface | What Gets Extracted | Works on V4.1.126 | Native Right-Click on EDA v5 |
| :--- | :--- | :---: | :---: |
| **Schematic Canvas** | Designator, MPN, **LCSC C# (`SupplierId`)**, footprint, full pin→net map, 1-hop neighbor components, NC/floating pins, optional ERC & viewport image | ✅ `Ctrl+Shift+C` / HUD / Header | ✅ 24 targets (`ESCH_RightClickMenuTarget`) |
| **PCB Canvas** | Components, pads, tracks (`getEntireTrack(true)` total length + via count), **differential pair partner & ΔL**, **stackup summary**, **nearby cached DRC (`getDrcResult`)**, 3D BBoxes | ✅ `Ctrl+Shift+C` / HUD / Header | ✅ 15 targets (`EPCB_RightClickMenuTarget`) |
| **Bottom Library / LCSC Panel** | `LIB_SelectControl.getSelectedLibraryRowInfo()` → `LIB_Device.get()` (MPN, LCSC C#, footprint, JLC Basic/Extended category, specs) | ✅ Opt-in Right-Click + Shortcut / HUD | ✅ 7 targets (`ESYS_RightClickMenuTarget`) |
| **Symbol & Footprint Editor** | Exact pin table (`SCH_PrimitivePin`) or pad table (`PCB_PrimitivePad` incl. hole, solder/paste mask expansion) for datasheet verification | ✅ `Ctrl+Shift+C` / HUD / Header | ✅ Follows SCH/PCB targets |
| **Empty Selection (Fallback)** | Current sheet / board architecture summary (layers, core ICs, net count, DRC status) | ✅ Automatic | ✅ `CANVAS` / `CANVAS_BLANK` |

---

## Quick Start

**Windows · JLCEDA Pro 4.1.126 · Codex Desktop**

Select a PCB component, press **Ctrl+Shift+C** or choose **Copy for AI → Copy for AI (当前选区)** and press **Ctrl+V** in a local Codex Desktop chat. Pair once before first use. Importing the extension alone defaults to plain text.

The [60-second demo](https://github.com/cottman99/eda-bridge-runtime#readme) shows a paired session. The Agent checks the FSMC bus names using the U1 selection alone. Other clients may display a link instead of a card.

### 1. Install the matching packages

Use Python 3.10+, JLCEDA Pro Desktop with its CLI and Codex Desktop under one Windows account with the same temporary directory. Keep one JLCEDA project window open. Unzip the [Windows bundle](https://github.com/cottman99/jlceda-agent-bridge/releases/download/v0.6.0a7.post2/jlceda-codex-windows-0.6.0a7.post2.zip) and run these commands in PowerShell from the extracted directory. The installer enables the extension, header menu and external interactions to read the local pairing file and send selections to the loopback service.

```powershell
$dir = Join-Path $HOME ".jlceda-codex"
py -3 -m venv $dir
$agent = Join-Path $dir "Scripts\jlceda-agent.exe"
& "$dir\Scripts\python.exe" -m pip install --no-index --find-links . "jlceda-agent-bridge==0.6.0a7.post2" "eda-bridge-runtime==0.6.0a7.post1"
& $agent extension install --eext .\jlceda-copy-for-ai-0.6.5.eext
& $agent codex --show-path
```

Check that `ok` and `script_loaded` are both `true`. If the script did not load, reopen the project and run `& $agent extension status`. Check for **Copy for AI** in the top menu before pairing.

Keep the last printed **path**. The file appears when the service starts. It contains a token and must stay private.

### 2. Choose one connection

- **New MCP setup**. Run `codex mcp add eda-bridge-runtime -- "$agent" codex`. Quit and reopen Codex Desktop and open a local chat. Codex now starts the receiver. Without the codex command, add the same STDIO server in MCP settings using the full path printed by `$agent` as the command and `codex` as the argument.
- **Existing eda-bridge-runtime MCP or plugin**. Keep it and run `& $agent codex --sidecar` in the same window. Leave it running during use. On subsequent starts run `& "$HOME\.jlceda-codex\Scripts\jlceda-agent.exe" codex --sidecar`. Both processes must share the same Runtime home, including any custom `EDA_RUNTIME_HOME`.

### 3. Pair once and verify the same selection

1. Open **Copy for AI → 设置 / 连接 EDA Bridge Runtime**. Select **Connected**, enter the absolute path from step 1 under **Codex 配对文件**, click **测试连接** and then **保存设置**. Close the panel.
2. Select a PCB component. Choose **Copy for AI → Copy for AI (当前选区)**. Check the designator in the confirmation, then press **Ctrl+V** in a local Codex Desktop chat. Look for one resource mention with that designator. Depending on the editor version, it can appear as a blue inline label or a rounded chip.
3. Send the chip with “Read only this resource. Return the designator, object ID and coordinates. Mark absent fields unknown.” Compare with the selected object. A plain link or an unreadable resource fails this check.

If copying fails, avoid pasting stale clipboard data. Check external interactions, the pairing path and service status. HTTP 400 can indicate an older receiver. Upgrade both packages. For plain text, check Connected mode, the exact server name `eda-bridge-runtime` and normal paste.

## Companion Ecosystem

| Package | EDA Domain |
| :--- | :--- |
| **[eda-bridge-runtime](https://github.com/cottman99/eda-bridge-runtime)** | Unified MCP server, MCP Resources (`eda://c/…`, `eda://live/…`), dual-format clipboard, `/ui` console |
| **[virtuoso-agent-bridge](https://github.com/cottman99/virtuoso-agent-bridge)** | Cadence Virtuoso / Maestro / ViVA / Spectre (IC / MMIC) |
| **[ads-agent-bridge](https://github.com/cottman99/ads-agent-bridge)** | Keysight ADS DE / DDS / Momentum EM (RF / Microwave) |
| **[ansysem-agent-bridge](https://github.com/cottman99/ansysem-agent-bridge)** | Ansys AEDT / 3D HFSS / HFSS 3D Layout (3D EM / Packaging) |
| **[jlceda-agent-bridge](https://github.com/cottman99/jlceda-agent-bridge)** | JLCEDA Pro / EasyEDA Pro (Schematic / PCB / LCSC Library) |
