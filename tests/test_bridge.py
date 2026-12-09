"""Unit tests for JLCEDA Agent Bridge Protocol v2 adapter, discovery, context store, and docs."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from eda_bridge_runtime.protocol import RequestEnvelope

from jlceda_agent_bridge.cli import main as cli_main
from jlceda_agent_bridge.context_store import (
    extract_context_id,
    format_copy_link,
    get_context_refs,
    list_context_refs,
    write_context_ref,
)
from jlceda_agent_bridge.discovery import discover_jlceda_installations
from jlceda_agent_bridge.docs_backend import JlcedaDocsBackend
from jlceda_agent_bridge.runtime_server import build_runtime


class _FakeCliClient:
    def __init__(self) -> None:
        self.calls: list[tuple[str, Any]] = []

    def doctor(self, *, timeout: float = 15.0) -> dict[str, Any]:
        del timeout
        return {"ok": True, "value": {"connected": True, "endpoint": "JLCEDAProTest"}}

    def list_sessions(self, *, timeout: float = 15.0) -> list[dict[str, Any]]:
        del timeout
        return [{"sessionId": "sess-1", "path": "demo.eprj3", "headless": False}]

    def open_session(
        self, *, path: str | Path | None = None, headless: bool = True, timeout: float = 60.0
    ) -> dict[str, Any]:
        del timeout
        self.calls.append(("open", str(path), headless))
        return {"sessionId": "sess-headless", "path": str(path or ""), "headless": headless}

    def close_session(
        self, session_id: str, *, destroy: bool = True, timeout: float = 30.0
    ) -> dict[str, Any]:
        del timeout
        self.calls.append(("close", session_id, destroy))
        return {"sessionId": session_id, "status": "closed"}

    def invoke(
        self,
        session_id: str,
        code: str,
        *,
        args: dict[str, Any] | None = None,
        ext_uuid: str | None = None,
        timeout: float | None = None,
    ) -> dict[str, Any]:
        del ext_uuid, timeout
        self.calls.append(("invoke", session_id, len(code), args))
        if "pcb_Drc" in code:
            return {
                "ok": True,
                "value": {
                    "domain": "pcb",
                    "source": "cached",
                    "result": {"state": "passed", "totalCount": 0},
                },
                "logs": [],
                "durationMs": 42,
            }
        if "generateIndicatorMarkers" in code:
            return {
                "ok": True,
                "value": {"markerResult": True, "crossProbeResult": True},
                "logs": [],
                "durationMs": 12,
            }
        if "removeIndicatorMarkers" in code:
            return {"ok": True, "value": {"removed": True}, "logs": [], "durationMs": 5}
        return {
            "ok": True,
            "value": {
                "version": "4.1.126",
                "isClient": True,
                "document": {"documentType": 1, "uuid": "doc-1", "tabId": "tab-1"},
                "selection": [
                    {
                        "id": "p1",
                        "type": "Component",
                        "designator": "U3",
                        "name": "TPS54302",
                        "supplierId": "C155786",
                    }
                ],
                "counts": {"components": 12},
            },
            "logs": [],
            "durationMs": 18,
        }

    def doc_api(
        self,
        *,
        class_name: str | None = None,
        method_name: str | None = None,
        search: str | None = None,
        timeout: float = 30.0,
    ) -> dict[str, Any]:
        del search, timeout
        if class_name:
            return {
                "ok": True,
                "value": {
                    "className": class_name,
                    "methodName": method_name,
                    "title": f"Doc for {class_name}",
                },
            }
        return {
            "ok": True,
            "value": {
                "types": [
                    {
                        "name": "PCB_SelectControl",
                        "comment": "PCB 选择控制类",
                        "visibility": "public",
                    },
                    {
                        "name": "SCH_SelectControl",
                        "comment": "原理图选择控制类",
                        "visibility": "public",
                    },
                    {"name": "PCB_Drc", "comment": "PCB 设计规则检查类", "visibility": "public"},
                ]
            },
        }

    def doc_format(
        self, *, type_name: str | None = None, search: str | None = None, timeout: float = 30.0
    ) -> dict[str, Any]:
        del search, timeout
        if type_name:
            return {"ok": True, "value": {"name": type_name, "comment": "Format type"}}
        return {
            "ok": True,
            "value": {"types": [{"name": "EPadShapeType", "comment": "焊盘形状类型"}]},
        }


def test_discovery_reads_package_json_version(tmp_path: Path) -> None:
    app_dir = tmp_path / "lceda-pro-v4"
    (app_dir / "resources" / "app").mkdir(parents=True)
    exe = app_dir / ("lceda-pro.exe" if Path("C:/").exists() else "lceda-pro")
    exe.write_bytes(b"stub")
    (app_dir / "resources" / "app" / "package.json").write_text(
        json.dumps({"name": "client.pro.lceda.cn", "version": "4.1.126.e878aa07"}),
        encoding="utf-8",
    )
    found = discover_jlceda_installations(extra_roots=[app_dir])
    matches = [i for i in found if i.root == app_dir.resolve()]
    assert len(matches) == 1
    assert matches[0].version == "4.1.126.e878aa07"


def test_context_store_roundtrip_and_link_formats(tmp_path: Path) -> None:
    stored = write_context_ref(
        {
            "eda": "jlceda",
            "scope": "selection",
            "target": {"document_name": "PowerSheet", "eda_version": "4.1.126"},
            "selection": [{"kind": "component", "id": "e1", "name": "U3"}],
            "summary": "[JLCEDA:SCH] U3 TPS54302 C155786",
        },
        store_dir=tmp_path,
    )
    cid = stored["id"]
    assert stored["schema"] == "eda.context-ref/v1"
    assert stored["uri"] == f"eda://c/{cid}"
    assert stored["label"] == "JLCEDA · PowerSheet · U3"

    mcp_link = format_copy_link(cid, stored["label"], fmt="mcp-resource")
    assert f"mcp-resource://eda-bridge-runtime/eda%3A%2F%2Fc%2F{cid}" in mcp_link
    assert extract_context_id(mcp_link) == cid
    assert extract_context_id(f"@eda-bridge-runtime:eda://c/{cid}") == cid

    listed = list_context_refs(limit=5, store_dir=tmp_path)
    assert [x["id"] for x in listed] == [cid]
    found, missing = get_context_refs([mcp_link, "dead00"], store_dir=tmp_path)
    assert len(found) == 1 and found[0]["id"] == cid
    assert missing == ["dead00"]


def test_docs_backend_caches_and_queries(tmp_path: Path) -> None:
    client = _FakeCliClient()
    backend = JlcedaDocsBackend(client=client, cache_dir=tmp_path)  # type: ignore[arg-type]
    status = backend.status()
    assert status["available"] is True
    assert status["type_count"] == 3
    assert status["format_type_count"] == 1

    q = backend.query("SelectControl")
    assert len(q["hits"]) == 2
    assert q["hits"][0]["name"] in {"PCB_SelectControl", "SCH_SelectControl"}

    doc = backend.get("api:PCB_Drc.getDrcResult")
    assert doc["class_name"] == "PCB_Drc"
    assert doc["method_name"] == "getDrcResult"


def test_runtime_adapter_core_operations(tmp_path: Path) -> None:
    client = _FakeCliClient()
    rt = build_runtime(
        tmp_path / "ledger.sqlite3",
        client=client,  # type: ignore[arg-type]
        contexts_path=tmp_path / "contexts",
        runtime_path=tmp_path / "runtime",
        installations_fn=lambda: [{"root": str(tmp_path), "version": "4.1.126"}],
    )

    # bridge.info
    resp_info = rt.execute(RequestEnvelope(operation="bridge.info", target={"eda": "jlceda"}))
    assert resp_info.status == "completed"
    assert resp_info.data["bridge"] == "jlceda-agent-bridge"
    assert resp_info.data["sessions"][0]["sessionId"] == "sess-1"

    # eda.inspect + capture_context
    resp_insp = rt.execute(
        RequestEnvelope(
            operation="eda.inspect",
            target={"eda": "jlceda"},
            payload={"action": "summary", "capture_context": True},
        )
    )
    assert resp_insp.status == "completed"
    cap = resp_insp.data["captured_context"]
    assert cap["uri"].startswith("eda://c/")

    # eda.inspect with direct code (MCP ControlPlane.inspect contract)
    resp_code = rt.execute(
        RequestEnvelope(
            operation="eda.inspect",
            target={"eda": "jlceda"},
            payload={"code": "return eda.sys_Environment.getEditorCurrentVersion();"},
        )
    )
    assert resp_code.status == "completed"
    assert resp_code.data["action"] == "eval_js"

    # context.get resolves via runtime wire contract (`ids` -> dict keyed by id)
    resp_ctx = rt.execute(
        RequestEnvelope(
            operation="context.get",
            target={"eda": "jlceda"},
            payload={"ids": [cap["id"], "dead00"]},
        )
    )
    assert resp_ctx.status == "completed"
    assert isinstance(resp_ctx.data["contexts"], dict)
    assert cap["id"] in resp_ctx.data["contexts"]
    assert resp_ctx.data["contexts"][cap["id"]]["uri"] == cap["uri"]
    assert resp_ctx.data["missing"] == ["dead00"]

    # Legacy `refs` payload also stays supported and returns the same dict shape
    resp_ctx_refs = rt.execute(
        RequestEnvelope(
            operation="context.get",
            target={"eda": "jlceda"},
            payload={"refs": [cap["uri"]]},
        )
    )
    assert resp_ctx_refs.status == "completed"
    assert cap["id"] in resp_ctx_refs.data["contexts"]

    # context.list includes latest_id for remote mirroring parity
    resp_list = rt.execute(
        RequestEnvelope(
            operation="context.list",
            target={"eda": "jlceda"},
            payload={"limit": 5},
        )
    )
    assert resp_list.status == "completed"
    assert resp_list.data["latest_id"] == cap["id"]

    # eda.live_patch (highlight) + rollback (clear_markers)
    resp_patch = rt.execute(
        RequestEnvelope(
            operation="eda.live_patch",
            target={"eda": "jlceda"},
            payload={
                "action": "highlight",
                "markers": [{"type": "circle", "x": 100, "y": 100, "r": 25}],
                "components": ["U3"],
            },
            idempotency_key="idem-highlight-1",
        )
    )
    assert resp_patch.status == "completed"
    assert resp_patch.data["rollback_kind"] == "clear_markers"

    resp_rb = rt.execute(
        RequestEnvelope(
            operation="eda.rollback",
            target={"eda": "jlceda"},
            payload={"patch_id": resp_patch.data["patch_id"]},
            idempotency_key="idem-rollback-1",
        )
    )
    assert resp_rb.status == "completed"
    assert resp_rb.data["rolled_back"] is True

    # eda.copy_solve on isolated project copy
    proj = tmp_path / "demo.eprj3"
    proj.mkdir()
    (proj / "project.json").write_text("{}", encoding="utf-8")
    resp_solve = rt.execute(
        RequestEnvelope(
            operation="eda.copy_solve",
            target={"eda": "jlceda"},
            payload={"project_path": str(proj), "task": "drc", "isolate_copy": True},
            idempotency_key="idem-solve-1",
        )
    )
    assert resp_solve.status == "completed"
    assert resp_solve.data["isolated"] is True
    assert resp_solve.data["value"]["result"]["state"] == "passed"


def test_cli_extension_info(capsys: Any) -> None:
    rc = cli_main(["extension", "info"])
    assert rc == 0
    out = json.loads(capsys.readouterr().out)
    assert "extension_dir" in out


def test_control_plane_resolves_jlceda_context_with_empty_cache(tmp_path: Path) -> None:
    from eda_bridge_runtime.connections import ConnectionRegistry, ConnectionSpec
    from eda_bridge_runtime.control_plane import ControlPlane

    client = _FakeCliClient()
    rt = build_runtime(
        tmp_path / "ledger.sqlite3",
        client=client,  # type: ignore[arg-type]
        contexts_path=tmp_path / "jlceda-contexts",
        runtime_path=tmp_path / "runtime",
        installations_fn=lambda: [{"root": str(tmp_path), "version": "4.1.126"}],
    )
    stored = write_context_ref(
        {
            "id": "abc123",
            "eda": "jlceda",
            "scope": "selection",
            "target": {"document_name": "MainSch", "eda_version": "4.1.126"},
            "selection": [{"kind": "component", "id": "e1", "name": "U1"}],
            "summary": "[JLCEDA:SCH] U1",
        },
        store_dir=tmp_path / "jlceda-contexts",
    )

    class _InProcessTransport:
        def request(self, envelope: RequestEnvelope, *, timeout_seconds: float | None = None):
            del timeout_seconds
            return rt.execute(envelope)

        def close(self) -> None:
            return None

    reg = ConnectionRegistry(tmp_path / "connections.json")
    reg.upsert(
        ConnectionSpec(
            connection_id="local-jlceda",
            eda="jlceda",
            kind="local",
            command=("python", "-m", "jlceda_agent_bridge", "runtime", "serve"),
        )
    )
    cp = ControlPlane(
        reg,
        state_dir=tmp_path / "cp-state",
        transport_factory=lambda _spec: _InProcessTransport(),
        local_context_dirs=(),
    )
    try:
        resolved = cp.resolve_contexts(["eda://c/abc123"])
        assert resolved["missing"] == []
        assert len(resolved["contexts"]) == 1
        assert resolved["contexts"][0]["id"] == stored["id"]
        assert resolved["contexts"][0]["connection_id"] == "local-jlceda"
    finally:
        cp.close()


def test_extension_manager_install_hot_reload_and_headless(tmp_path: Path) -> None:
    import zipfile

    from jlceda_agent_bridge.extension_manager import extension_status, install_extension

    eext = tmp_path / "demo-0.6.0.eext"
    with zipfile.ZipFile(eext, "w") as zf:
        zf.writestr(
            "extension.json",
            json.dumps(
                {
                    "name": "jlceda-copy-for-ai",
                    "uuid": "8c4e1a2b9f0d47c3a6e5b1d8c2f40917",
                    "version": "0.6.0",
                    "entry": "./dist/index",
                }
            ),
        )
        zf.writestr("dist/index.js", "console.log('ok');")

    class _ExtClient(_FakeCliClient):
        def __init__(self, sessions: list[dict[str, Any]]) -> None:
            super().__init__()
            self._sessions = sessions

        def list_sessions(self, *, timeout: float = 15.0) -> list[dict[str, Any]]:
            del timeout
            return list(self._sessions)

        def invoke(
            self,
            session_id: str,
            code: str,
            *,
            args: dict[str, Any] | None = None,
            ext_uuid: str | None = None,
            timeout: float | None = None,
        ) -> dict[str, Any]:
            del ext_uuid, timeout
            self.calls.append(("invoke", session_id, len(code), args))
            if "importExtensionPackages" in code:
                return {
                    "ok": True,
                    "value": {
                        "ok": True,
                        "existed": True,
                        "user": "LCSC",
                        "installed_count": 1,
                        "entry": {
                            "uuid": "8c4e1a2b9f0d47c3a6e5b1d8c2f40917",
                            "name": "jlceda-copy-for-ai",
                            "version": "0.6.0",
                            "is_enable": True,
                            "is_allow_external_interactions": True,
                            "is_show_at_header_menu": True,
                        },
                    },
                }
            return {
                "ok": True,
                "value": {
                    "ok": True,
                    "installed": True,
                    "script_loaded": True,
                    "user": "LCSC",
                    "total_extensions": 1,
                },
            }

    # Case 1: Active visible GUI session -> hot-reloads in place without opening temp session
    gui_client = _ExtClient(
        [{"sessionId": "gui-1", "status": "open", "headless": False, "origin": "user"}]
    )
    res_gui = install_extension(eext, client=gui_client)  # type: ignore[arg-type]
    assert res_gui["ok"] is True
    assert res_gui["session_id"] == "gui-1"
    assert res_gui["opened_temp_session"] is False
    assert res_gui["hot_reloaded"] is True
    assert not any(c[0] == "open" for c in gui_client.calls)

    # Case 2: No active session -> opens headless session, installs, and destroys it cleanly
    headless_client = _ExtClient([{"sessionId": "old-1", "status": "closed", "headless": True}])
    res_hl = install_extension(eext, client=headless_client)  # type: ignore[arg-type]
    assert res_hl["ok"] is True
    assert res_hl["opened_temp_session"] is True
    assert any(c[0] == "open" for c in headless_client.calls)
    assert any(c[0] == "close" for c in headless_client.calls)

    st = extension_status(client=gui_client)  # type: ignore[arg-type]
    assert st["installed"] is True
    assert st["script_loaded"] is True
