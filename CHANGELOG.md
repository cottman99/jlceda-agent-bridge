# Changelog

## 0.6.0a8 - 2026-12-17

- Pair JLCEDA Pro with Codex Desktop using the Windows bundle. It includes Runtime 0.6.0a8 and extension 0.6.5. Importing the extension alone still copies text.

## 0.6.0a7.post2 - 2026-12-17

- The Windows bundle now installs Runtime 0.6.0a7.post1 alongside the 0.6.5 extension. Pair once in Connected mode, then use Ctrl+Shift+C to copy a selection. Standalone mode copies text.

## 0.6.0a7.post1 - 2026-12-15

- Prefer a visible project over a blank welcome window. The installer checks the installed version and verifies that the script loaded in the selected project before reporting a successful hot reload.

## 0.6.0a7 - 2026-12-15

- Install the Windows bundle with extension 0.6.5 and Runtime 0.6.0a7. Check the selected PCB object in Codex using the paired receiver.

## 0.6.0a6.post3 - 2026-12-14

- Match PCB positions to the editor's properties pane, including a shifted canvas origin. The extension labels the position frame and keeps the selection bounds in native data coordinates.
- Codex may show a blue inline resource mention. Check the object ID and coordinates after sending the reference.

## 0.6.0a6.post2 - 2026-12-14

- Place Windows pairing metadata under the user's temporary directory. Pro 4.1.126 could not read the default Runtime profile path. Re-run `jlceda-agent codex --show-path` and update the path in Connected mode. Existing selections stay in the original store.

## 0.6.0a6.post1 - 2026-12-14

- Install the 0.6.3 extension with the matching Runtime. Pro 4.1.126 now finds the injected SDK and can send chunked PCB selections.
- Run `jlceda-agent codex` as the MCP server for a local pairing file that survives port and token changes. Existing MCP users can run only the clipboard endpoint with `--sidecar`.
- Connected mode reports an unconfirmed copy instead of falling back to plain text.

## 0.6.0a6 - 2026-12-12

- Align the source installation with the shared runtime. The attached 0.6.1 extension is unchanged and requires an explicit library selection.

## 0.6.0a5 - 2026-12-12

- The library command now asks you to select a valid library row if its ID is unavailable. It no longer sends the background canvas. Import the attached 0.6.1 extension for this fix.

All notable changes to `jlceda-agent-bridge` will be documented in this file.

## [0.6.0a3] - 2026-12-10

- **P0 `save_policy` & `docs.get` contract fixes**: Accept `user_approval`/`agent_decided`/`auto_save` (with `no_save` alias) and canonical `path` + `max_chars` on `docs.get`.
- **Versioned docs caching & atomic writes**: Add in-memory/disk version-keyed docs caches with atomic `os.replace` writes and install-version invalidation; depend on `eda-bridge-runtime>=0.6.0a3,<0.7`.

## [0.6.0a2] - 2026-12-09

- **Fix silent `code` ignore & real cancellation**: Default `eda.copy_solve` / `background` with `code` to `eval_js` (rejecting conflicting `task`), wire `cli_client.py` to `run_owned_process(kill_tree=True)` with `check_cancellation()` and `max_runtime_seconds`.
- **Reject unsupported `branch_name` & retire in-place rollback**: Return explicit `unsupported_operation` for `branch_name` and `eda.rollback`, align `save_policy` / `source_disk_state` / `target_dirty` / `save_result` / `partial_mutation_possible`, and depend on `eda-bridge-runtime>=0.6.0a2,<0.7`.

## [0.6.0a1] - 2026-12-09

### Added
- Initial Protocol v2 Python bridge (`jlceda-agent-bridge`) implementing all 13 canonical `eda-bridge-runtime` operations (`bridge.info`, `context.list`, `context.get`, `docs.*`, `job.*`, `eda.inspect`, `eda.live_patch`, `eda.copy_solve`, `eda.rollback`) over the official `lceda-pro` CLI.
- Dual-mode JLCEDA Pro / EasyEDA Pro extension (`.eext`) built against `@jlceda/pro-api-types@^0.4.33`:
  - **Connected Mode (`eda-bridge-runtime`)**: mints `eda.context-ref/v1` capsules (`eda://c/<id>`) and copies dual-format Codex cards / DeepSeek Harness chips via local runtime loopback.
  - **Standalone Mode (`jlc-ext.com`, zero external permission)**: compact `< 350 token` semantic context blocks via modeless IFrame Mini-HUD (`Ctrl+Shift+C`, top header menus, live selection tracking).
  - **V4.1.126 / V4.2 + Day-0 EDA v5 auto-unlock**: automatic runtime feature detection for 46 native right-click menu hooks (`SCH_RightClickMenu` 24 + `PCB_RightClickMenu` 15 + `SYS_RightClickMenu` 7) plus `SYS_ExternalApi` reverse canvas highlight/locate (`generateIndicatorMarkers`, `doCrossProbeSelect`).
- Fast local `lceda-pro doc api` & `doc format` documentation backend with JSON index caching.
