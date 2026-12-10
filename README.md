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

**JLCEDA Agent Bridge (`v0.6.0a4`)** is the 4th companion vendor bridge in the **[EDA Bridge Runtime](https://github.com/cottman99/eda-bridge-runtime)** Protocol v2 ecosystem—completing the silicon-to-board stack alongside **Cadence Virtuoso**, **Keysight ADS**, and **Ansys HFSS**.

It ships two tightly integrated pieces in one repository:

1. **Dual-Mode JLCEDA Pro `.eext` Extension (`extension/`)** — built against **`@jlceda/pro-api-types@^0.4.33`**
   - **Standalone Mode (Zero External Permission, Zero Local Backend)**: Select components, pins, wires, PCB tracks, vias, differential pairs, or LCSC library rows → press **`Ctrl+Shift+C`** or click the modeless **Copy for AI Mini-HUD** → copies a compact `< 350 token` semantic context block ready for DeepSeek, ChatGPT, Claude, Codex, or Doubao.
   - **Connected Mode (`eda-bridge-runtime`)**: Posts `eda.context-ref/v1` directly to local `eda-bridge-runtime` (`POST /v1/contexts` with `copy_to_clipboard: true`) so `Ctrl+V` turns into **native clickable cards in Codex Desktop / VS Code**, **blue inline chips in DeepSeek Harness**, and live **MCP Resources** across 11 AI clients.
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

### 1. Install the Python Bridge & Connect to `eda-bridge-runtime`

```bash
pip install -e .
jlceda-agent --pretty doctor
eda-runtime connect --local
```

Verify local API docs and active sessions:

```bash
jlceda-agent --pretty docs query SelectControl
jlceda-agent --pretty docs get api:PCB_Drc.getDrcResult
jlceda-agent --pretty context list
```

### 2. Build & Install the `.eext` Extension in JLCEDA Pro (`V4.1.126+`)

```bash
cd extension
npm install
npm test
npm run build
```

This produces `extension/build/jlceda-copy-for-ai-0.6.0.eext`.

1. Open **JLCEDA Pro (嘉立创 EDA 专业版 `V4.1.126+`)** → **高级 → 扩展管理器 → 导入本地扩展**, select `jlceda-copy-for-ai-0.6.0.eext`.
2. **Standalone Mode works immediately with zero extra permissions**: select any schematic component, PCB trace/via, or bottom-library part and press **`Ctrl+Shift+C`** (or open the **Copy for AI Mini-HUD** from the top menu).
3. **Optional Connected Mode (`eda://c/<id>` cards in Codex / DSH / Claude) & Native Right-Click Menus**:
   - In **扩展管理器 → 已安装 → Copy for AI**, enable **外部交互 (External Interaction)**.
   - Open HUD **Settings**, paste your `eda-bridge-runtime` loopback URL (`http://127.0.0.1:18765`) and Bearer token from `eda-runtime serve`, and toggle **Connected Mode**.

---

## Companion Ecosystem (`v0.6.0a4`)

| Package | EDA Domain |
| :--- | :--- |
| **[eda-bridge-runtime](https://github.com/cottman99/eda-bridge-runtime)** | Unified MCP server, MCP Resources (`eda://c/…`, `eda://live/…`), dual-format clipboard, `/ui` console |
| **[virtuoso-agent-bridge](https://github.com/cottman99/virtuoso-agent-bridge)** | Cadence Virtuoso / Maestro / ViVA / Spectre (IC / MMIC) |
| **[ads-agent-bridge](https://github.com/cottman99/ads-agent-bridge)** | Keysight ADS DE / DDS / Momentum EM (RF / Microwave) |
| **[ansysem-agent-bridge](https://github.com/cottman99/ansysem-agent-bridge)** | Ansys AEDT / 3D HFSS / HFSS 3D Layout (3D EM / Packaging) |
| **[jlceda-agent-bridge](https://github.com/cottman99/jlceda-agent-bridge)** | JLCEDA Pro / EasyEDA Pro (Schematic / PCB / LCSC Library) |
