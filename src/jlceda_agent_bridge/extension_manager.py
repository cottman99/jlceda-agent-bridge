"""Programmatic `.eext` extension installation, hot-reload, and status for JLCEDA Pro.

Uses JLCEDA Pro's official CLI (`lceda-pro`) command space and built-in
``extensionApi.*`` RPC endpoints so installing or upgrading the Copy-for-AI
extension requires zero manual UI clicks and persists across restarts.
"""

from __future__ import annotations

import base64
import json
import zipfile
from collections.abc import Mapping
from contextlib import suppress
from pathlib import Path
from typing import Any

from .cli_client import JlcedaCliClient
from .paths import extension_dir, find_built_eext

_CLOSED_STATUSES = frozenset({"closed", "aborted", "exited"})


def read_eext_manifest(eext_path: Path) -> dict[str, Any]:
    """Read and validate ``extension.json`` inside a packaged ``.eext`` archive."""
    path = Path(eext_path).resolve()
    if not path.is_file():
        raise FileNotFoundError(f"JLCEDA extension package not found: {path}")
    with zipfile.ZipFile(path, "r") as zf:
        raw = zf.read("extension.json").decode("utf-8")
    manifest = json.loads(raw)
    if not isinstance(manifest, dict) or not manifest.get("uuid") or not manifest.get("name"):
        raise ValueError(f"Invalid extension.json inside {path}")
    return manifest


def default_extension_uuid() -> str:
    """Return the UUID declared by the bundled ``extension/extension.json``."""
    manifest_path = extension_dir() / "extension.json"
    if manifest_path.is_file():
        data = json.loads(manifest_path.read_text(encoding="utf-8"))
        if isinstance(data, Mapping) and data.get("uuid"):
            return str(data["uuid"])
    eext = find_built_eext()
    if eext is not None:
        return str(read_eext_manifest(eext)["uuid"])
    return "8c4e1a2b9f0d47c3a6e5b1d8c2f40917"


def _pick_or_open_session(
    client: JlcedaCliClient,
    *,
    preferred_session_id: str | None = None,
) -> tuple[str, bool, bool]:
    """Return ``(session_id, opened_temp, is_live_gui_hot_reload)``."""
    if preferred_session_id:
        return preferred_session_id, False, True
    active = [
        s
        for s in client.list_sessions(timeout=15.0)
        if str(s.get("status") or "").strip().lower() not in _CLOSED_STATUSES and s.get("sessionId")
    ]
    if active:
        # The welcome window is visible and user-owned even after a project opens.
        active.sort(
            key=lambda s: (
                0 if not s.get("headless") else 1,
                0 if s.get("path") else 1,
                0 if str(s.get("origin") or "") == "user" else 1,
            )
        )
        return str(active[0]["sessionId"]), False, not bool(active[0].get("headless"))
    opened = client.open_session(headless=True, timeout=45.0)
    sid = str(opened.get("sessionId") or "")
    if not sid:
        raise RuntimeError(f"Failed to open JLCEDA Pro session: {opened}")
    return sid, True, False


def _wait_ready_js(max_iters: int = 60) -> str:
    return f"""
        const g = globalThis;
        const bus = g._MSG_BUS2_EXTAPI_;
        if (!bus || typeof bus.rpcCall !== 'function') {{
            throw new Error('_MSG_BUS2_EXTAPI_ unavailable in JLCEDA Pro session');
        }}
        let userInfo = null;
        let indexList = null;
        let readyErr = null;
        for (let i = 0; i < {int(max_iters)}; i++) {{
            try {{
                userInfo = await eda.sys_Environment.getUserInfo();
                if (userInfo && userInfo.uuid) {{
                    indexList = await bus.rpcCall('extensionApi.getExtensionsIndex');
                    if (Array.isArray(indexList)) {{
                        readyErr = null;
                        break;
                    }}
                }}
            }} catch (e) {{
                readyErr = String(e);
            }}
            await new Promise(r => setTimeout(r, 250));
        }}
        if (!userInfo || !userInfo.uuid) {{
            return {{ ok: false, error: 'not_logged_in', userInfo }};
        }}
        if (!Array.isArray(indexList)) {{
            return {{ ok: false, error: 'extension_db_not_ready', readyErr }};
        }}
    """


def install_extension(
    eext_path: str | Path | None = None,
    *,
    enable: bool = True,
    allow_external: bool = True,
    show_header_menu: bool = True,
    session_id: str | None = None,
    client: JlcedaCliClient | None = None,
) -> dict[str, Any]:
    """Install or upgrade a ``.eext`` package directly into JLCEDA Pro (zero manual clicks)."""
    resolved_eext = Path(eext_path).resolve() if eext_path is not None else find_built_eext()
    if resolved_eext is None or not resolved_eext.is_file():
        raise FileNotFoundError(
            "No built .eext package found. Run `npm run build` inside extension/ or pass --eext."
        )
    manifest = read_eext_manifest(resolved_eext)
    ext_uuid = str(manifest["uuid"])
    ext_name = str(manifest["name"])
    ext_version = str(manifest.get("version") or "")
    raw_bytes = resolved_eext.read_bytes()

    opts_json = json.dumps(
        {
            "eextB64": base64.b64encode(raw_bytes).decode("ascii"),
            "fileName": resolved_eext.name,
            "uuid": ext_uuid,
            "enable": bool(enable),
            "allowExternal": bool(allow_external),
            "showHeaderMenu": bool(show_header_menu),
        },
        ensure_ascii=False,
    )

    cli = client or JlcedaCliClient()
    sid, opened_temp, hot_reloaded = _pick_or_open_session(cli, preferred_session_id=session_id)
    try:
        code = f"""
            const opts = {opts_json};
            {_wait_ready_js(60)}
            const bin = atob(opts.eextB64);
            const bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
            const fileObj = new File([bytes], opts.fileName, {{ type: 'application/zip' }});

            const existed = indexList.some(x => x.uuid === opts.uuid);
            await bus.rpcCall('extensionApi.importExtensionPackages', {{
                files: [fileObj],
                action: 'autoInstall',
                isAllowExternalInteractions: opts.allowExternal,
                isShowAtHeaderMenu: opts.showHeaderMenu,
            }});
            await bus.rpcCall('extensionApi.setExtensionStatus', {{
                uuid: opts.uuid, statusName: 'isEnable', status: opts.enable,
            }});
            await bus.rpcCall('extensionApi.setExtensionStatus', {{
                uuid: opts.uuid,
                statusName: 'isAllowExternalInteractions',
                status: opts.allowExternal,
            }});
            await bus.rpcCall('extensionApi.setExtensionStatus', {{
                uuid: opts.uuid, statusName: 'isShowAtHeaderMenu', status: opts.showHeaderMenu,
            }});
            const after = await bus.rpcCall('extensionApi.getExtensionsIndex');
            const entry = Array.isArray(after) ? after.find(x => x.uuid === opts.uuid) : null;
            return {{
                ok: Boolean(entry),
                existed,
                user: userInfo.username || userInfo.uuid,
                installed_count: Array.isArray(after) ? after.length : 0,
                entry: entry ? {{
                    uuid: entry.uuid,
                    name: entry.config?.name,
                    version: entry.config?.version,
                    file_size: entry.fileSize,
                    is_enable: Boolean(entry.isEnable),
                    is_allow_external_interactions: Boolean(entry.isAllowExternalInteractions),
                    is_show_at_header_menu: Boolean(entry.isShowAtHeaderMenu),
                    installation_time: entry.installationTime,
                }} : null,
            }};
        """
        inv = cli.invoke(sid, code, timeout=45.0)
        val = inv.get("value") if isinstance(inv, Mapping) else {}
        if not isinstance(val, Mapping):
            val = {"ok": False, "raw": inv}
        installed = val.get("entry") or {}
        ok = bool(val.get("ok") and installed.get("version") == ext_version)
        error = val.get("error")
        loaded = False
        if ok and hot_reloaded and enable:
            state = extension_status(uuid=ext_uuid, session_id=sid, client=cli)
            loaded = bool(state.get("installed") and state.get("script_loaded"))
            if not loaded:
                ok = False
                error = (
                    "Extension installed but not loaded. Reopen the project "
                    "and check extension status."
                )
        if not ok and not error:
            error = "The installed extension version does not match the package."
        return {
            "ok": ok,
            "eext_path": str(resolved_eext),
            "uuid": ext_uuid,
            "name": ext_name,
            "version": ext_version,
            "session_id": sid,
            "opened_temp_session": opened_temp,
            "hot_reloaded": loaded,
            "script_loaded": loaded,
            "existed": bool(val.get("existed")),
            "user": val.get("user"),
            "installed_count": val.get("installed_count"),
            "entry": val.get("entry"),
            **({"error": error} if error else {}),
        }
    finally:
        if opened_temp:
            with suppress(Exception):
                cli.close_session(sid, destroy=True, timeout=15.0)


def extension_status(
    *,
    uuid: str | None = None,
    session_id: str | None = None,
    client: JlcedaCliClient | None = None,
) -> dict[str, Any]:
    """Query whether the extension is installed and active inside JLCEDA Pro."""
    target_uuid = str(uuid or default_extension_uuid())
    cli = client or JlcedaCliClient()
    sid, opened_temp, _ = _pick_or_open_session(cli, preferred_session_id=session_id)
    try:
        code = f"""
            const targetUuid = {json.dumps(target_uuid)};
            {_wait_ready_js(60)}
            const entry = indexList.find(x => x.uuid === targetUuid) || null;
            let scriptLoaded = Boolean(
                g._EXTAPI_SCRIPT_SPACES_ && g._EXTAPI_SCRIPT_SPACES_[targetUuid]
            );
            if (entry && entry.isEnable && !scriptLoaded) {{
                for (let i = 0; i < 20; i++) {{
                    await new Promise(r => setTimeout(r, 200));
                    if (g._EXTAPI_SCRIPT_SPACES_ && g._EXTAPI_SCRIPT_SPACES_[targetUuid]) {{
                        scriptLoaded = true;
                        break;
                    }}
                }}
            }}
            return {{
                ok: true,
                installed: Boolean(entry),
                script_loaded: scriptLoaded,
                user: userInfo.username || userInfo.uuid,
                total_extensions: indexList.length,
                entry: entry ? {{
                    uuid: entry.uuid,
                    name: entry.config?.name,
                    version: entry.config?.version,
                    file_size: entry.fileSize,
                    is_enable: Boolean(entry.isEnable),
                    is_allow_external_interactions: Boolean(entry.isAllowExternalInteractions),
                    is_show_at_header_menu: Boolean(entry.isShowAtHeaderMenu),
                    installation_time: entry.installationTime,
                }} : null,
            }};
        """
        inv = cli.invoke(sid, code, timeout=30.0)
        val = inv.get("value") if isinstance(inv, Mapping) else {}
        return dict(val) if isinstance(val, Mapping) else {"ok": False, "raw": inv}
    finally:
        if opened_temp:
            with suppress(Exception):
                cli.close_session(sid, destroy=True, timeout=15.0)


def uninstall_extension(
    *,
    uuid: str | None = None,
    session_id: str | None = None,
    client: JlcedaCliClient | None = None,
) -> dict[str, Any]:
    """Remove an installed extension from JLCEDA Pro via ``extensionApi.deleteExtension``."""
    target_uuid = str(uuid or default_extension_uuid())
    cli = client or JlcedaCliClient()
    sid, opened_temp, _ = _pick_or_open_session(cli, preferred_session_id=session_id)
    try:
        code = f"""
            const targetUuid = {json.dumps(target_uuid)};
            {_wait_ready_js(60)}
            const existed = indexList.some(x => x.uuid === targetUuid);
            if (existed) {{
                await bus.rpcCall('extensionApi.deleteExtension', targetUuid);
            }}
            const after = await bus.rpcCall('extensionApi.getExtensionsIndex');
            const stillPresent = Array.isArray(after) && after.some(x => x.uuid === targetUuid);
            return {{
                ok: !stillPresent,
                uuid: targetUuid,
                existed,
                removed: existed && !stillPresent,
            }};
        """
        inv = cli.invoke(sid, code, timeout=30.0)
        val = inv.get("value") if isinstance(inv, Mapping) else {}
        return dict(val) if isinstance(val, Mapping) else {"ok": False, "raw": inv}
    finally:
        if opened_temp:
            with suppress(Exception):
                cli.close_session(sid, destroy=True, timeout=15.0)
