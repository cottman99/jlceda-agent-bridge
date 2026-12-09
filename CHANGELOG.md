# Changelog

All notable changes to `jlceda-agent-bridge` will be documented in this file.

## [0.6.0a1] - 2026-12-09

### Added
- Initial Protocol v2 Python bridge (`jlceda-agent-bridge`) implementing all 13 canonical `eda-bridge-runtime` operations (`bridge.info`, `context.list`, `context.get`, `docs.*`, `job.*`, `eda.inspect`, `eda.live_patch`, `eda.copy_solve`, `eda.rollback`) over the official `lceda-pro` CLI.
- Dual-mode JLCEDA Pro / EasyEDA Pro extension (`.eext`) built against `@jlceda/pro-api-types@^0.4.33`:
  - **Connected Mode (`eda-bridge-runtime`)**: mints `eda.context-ref/v1` capsules (`eda://c/<id>`) and copies dual-format Codex cards / DeepSeek Harness chips via local runtime loopback.
  - **Standalone Mode (`jlc-ext.com`, zero external permission)**: compact `< 350 token` semantic context blocks via modeless IFrame Mini-HUD (`Ctrl+Shift+C`, top header menus, live selection tracking).
  - **V4.1.126 / V4.2 + Day-0 EDA v5 auto-unlock**: automatic runtime feature detection for 46 native right-click menu hooks (`SCH_RightClickMenu` 24 + `PCB_RightClickMenu` 15 + `SYS_RightClickMenu` 7) plus `SYS_ExternalApi` reverse canvas highlight/locate (`generateIndicatorMarkers`, `doCrossProbeSelect`).
- Fast local `lceda-pro doc api` & `doc format` documentation backend with JSON index caching.
