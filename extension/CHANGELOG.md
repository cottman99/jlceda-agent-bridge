# Changelog

## 0.6.1

- Reject missing library selections without copying the background canvas.

## 0.6.0

- Initial release of **Copy for AI — 嘉立创 EDA 选区 AI 胶囊** (`jlceda-copy-for-ai`).
- Added deterministic SCH, Symbol, PCB, Footprint, and Bottom Library semantic extractors.
- Added `< 350 token` Markdown formatter and canonical `eda.context-ref/v1` (`eda://c/<id>`) capsule builder.
- Added zero-permission Standalone Mini-HUD IFrame with auto-copy, fallback copy button, live selection pill, and inline Settings drawer.
- Added Connected Mode delivery to local `eda-bridge-runtime` (`POST /v1/contexts` + Bearer token + optional auto-discovery).
- Added dual-version `Ctrl+Shift+C` shortcut registration (V4.1 & V4.2+) and feature-detected V5 46-target native right-click menu registration.
- Added `jlcedaCopyForAi` External API (`captureCurrent`, `highlight`, `locate`, `clearMarkers`, `status`).
