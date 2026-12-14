# JLCEDA Agent Bridge — Capability, Version & Boundary Matrix (`v0.6.0a6.post3`)

This document is the single source of truth for **JLCEDA Pro / EasyEDA Pro (嘉立创 EDA 专业版)** capabilities, version/OS coverage, `Copy for AI` surface precision, and confirmed vendor API boundaries. It is updated as JLCEDA Pro versions and bridge capabilities evolve.

## Status Legend

- **`✅ Verified`**: Exercised and confirmed against a real JLCEDA Pro installation on the listed version and OS.
- **`🟡 Partial / Degraded`**: Works with an explicit, honest degradation or narrower scope.
- **`🧪 Day-0 / Unverified`**: Implemented against official `@jlceda/pro-api-types@^0.4.33` specs, pending live verification on the target EDA version.
- **`⛔ Vendor Limit`**: Confirmed upstream JLCEDA Pro API boundary (with exact technical evidence below).
- **`➖ N/A`**: Not applicable to this version or platform.

---

## 1. JLCEDA Pro Version × OS Support

| JLCEDA Pro Version | Windows | macOS / Linux | Notes |
| :--- | :---: | :---: | :--- |
| **V4.1.126+ (`pro-api/0.3.99`)** | ✅ Verified | 🧪 Day-0 / Unverified | Standalone zero-permission mode & Connected `eda://c/…` mode via `Ctrl+Shift+C`, Mini-HUD, top header menus, and opt-in bottom-library right-click; Python CLI bridge (`lceda-pro`) |
| **EDA v5 (`pro-api-types@^0.4.33`)** | 🧪 Day-0 / Unverified | 🧪 Day-0 / Unverified | Feature-detected Day-0 auto-unlock of **46 native right-click hooks** (24 SCH + 15 PCB + 7 SYS) |

---

## 2. `Copy for AI` Surface, Entry Point & Selection Precision

| JLCEDA Surface | Extracted Elements & Precision | V4.1.126 (`pro-api/0.3.99`) | EDA v5 (`pro-api-types@0.4.33`) |
| :--- | :--- | :---: | :---: |
| **Schematic Canvas** | Designator, MPN, LCSC C# (`SupplierId`), footprint, netlist-resolved pin→net map, 1-hop neighbors, NC/floating pins, optional ERC & viewport image | ✅ Verified (`Ctrl+Shift+C` / Mini-HUD / Header) | 🧪 Day-0 / Unverified (+ 24 native right-click targets) |
| **PCB Canvas** | Components, pads, tracks (`getEntireTrack(true)` total length + via count), differential pair partner & ΔL, stackup summary, nearby cached DRC (`getDrcResult`) | ✅ Verified (`Ctrl+Shift+C` / Mini-HUD / Header) | 🧪 Day-0 / Unverified (+ 15 native right-click targets, 3D BBoxes) |
| **Schematic / PCB Canvas Native Right-Click** | — | ⛔ Vendor Limit | 🧪 Day-0 / Unverified |
| **Symbol & Footprint Editor** | Pin table (`SCH_PrimitivePin`) or pad table (`PCB_PrimitivePad` incl. hole & solder/paste mask) | ✅ Verified (`Ctrl+Shift+C` / Mini-HUD / Header) | 🧪 Day-0 / Unverified |
| **Bottom Library / LCSC Panel** | `LIB_SelectControl.getSelectedLibraryRowInfo()` → `LIB_Device.get()` (MPN, LCSC C#, footprint, JLC Basic/Extended, specs) | 🟡 Partial / Degraded (`Ctrl+Shift+C` / Header + opt-in personal device RMB via `sys_RightClickMenu.changeMenu`) | 🧪 Day-0 / Unverified (+ 7 native `ESYS_RightClickMenuTarget` hooks) |
| **Reverse AI → Canvas Highlighting** | `jlcedaCopyForAi.highlight`, `locate`, `clearMarkers` (`SYS_ExternalApi`) | ✅ Verified (requires External Interaction permission) | 🧪 Day-0 / Unverified |

---

## 3. Execution, `save_policy`, Solvers & Docs (`Protocol v2`)

| Capability | Mechanism | Status | Boundary / Contract |
| :--- | :--- | :---: | :--- |
| **Read-Only Inspect (`eda.inspect`)** | Official `lceda-pro` CLI invocation | ✅ Verified | Read-only inspection via official CLI |
| **Live Edit (`eda.run mode="live"`)** | Official `lceda-pro` CLI JS execution | 🟡 Partial / Degraded | Rejects `branch_name`; reports `save_policy`, `source_disk_state`, `target_dirty`, `save_result`. `auto_save` returns `not_saved` with warning until project-wide save is verified. |
| **Programmatic Rollback (`eda.rollback`)** | Retired | ⛔ Vendor Limit | Explicitly returns `unsupported_operation`. |
| **Isolated Headless Check (`eda.run mode="copy_solve"`)** | Copies `.eprj3`/`.eprj` and runs `lceda-pro open --headless` (`eval_js` / DRC / stackup) | ✅ Verified | Non-destructive isolated copy; process-tree cleanup on cancel. |
| **Local API Docs (`eda.docs`)** | `lceda-pro doc api` & `lceda-pro doc format` with disk JSON index cache | ✅ Verified | Zero external network dependency; hot-cached local lookup. |

---

## 4. Confirmed Vendor Hard Limits

| Boundary | Status | Official Evidence |
| :--- | :---: | :--- |
| **V4.1.126 Schematic & PCB Canvas Native Right-Click** | ⛔ Vendor Limit | Verified against local `lceda-pro.exe doc api --search RightClickMenu` (`4.1.126.e878aa07` / `pro-api/0.3.99`): only `SYS_RightClickMenu` exists; `sch_RightClickMenu` and `pcb_RightClickMenu` do not exist in V4.1.126 and are gated behind EDA v5 feature detection. |
| **V4.1.126 Stackup Config Name & 3D Model BBox APIs** | ⛔ Vendor Limit | `getCurrentPhysicalStackingConfigurationName`, `getTheNumberOfCopperLayers`, and `PCB_PrimitiveComponent.get3DModelBBoxes` are absent in V4.1.126 (`pro-api/0.3.99`); safely optional-chained (`?.`) so V4.1.126 never crashes. |
