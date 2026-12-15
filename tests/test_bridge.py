"""Unit tests for JLCEDA Agent Bridge Protocol v2 adapter, discovery, context store, and docs."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest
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

    def executable(self) -> Path:
        return Path(sys.executable)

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


@pytest.mark.parametrize("doc_id", ["api:PCB_Drc.getDrcResult", "format:PCB"])
def test_docs_detail_memory_disk_refresh_and_truncation(tmp_path, monkeypatch, doc_id):
    client = _FakeCliClient()
    calls = []

    def fetch(**kwargs):
        calls.append(kwargs)
        return {"value": {"text": "完整 documentation", "revision": len(calls)}}

    monkeypatch.setattr(client, "doc_api", fetch)
    monkeypatch.setattr(client, "doc_format", fetch)
    backend = JlcedaDocsBackend(client=client, cache_dir=tmp_path)
    full = backend.get(doc_id)
    assert len(calls) == 1
    original_read = Path.read_text

    def forbid_read(*args, **kwargs):
        pytest.fail("Warm cache must not reread or parse JSON")

    with monkeypatch.context() as patch:
        patch.setattr(Path, "read_text", forbid_read)
        assert backend.get(doc_id) == full
        short = backend.get(doc_id, max_chars=5)
        assert short["truncated"] is True
        assert len(short["value"]) == 5
        assert backend.get(doc_id, max_chars=0)["value"] == ""
        assert backend.get(doc_id, max_chars=1000) == full
        short["id"] = "mutated"
        assert backend.get(doc_id) == full
    assert len(calls) == 1
    assert Path.read_text is original_read
    restarted = JlcedaDocsBackend(client=client, cache_dir=tmp_path)
    assert restarted.get(doc_id) == full
    assert len(calls) == 1
    refreshed = restarted.get(doc_id, refresh=True)
    assert refreshed["value"]["revision"] == 2
    assert backend.get(doc_id) == refreshed
    assert len(calls) == 2
    with pytest.raises(ValueError, match="non-negative"):
        backend.get(doc_id, max_chars=-1)


def test_docs_detail_invalidates_installed_version(tmp_path, monkeypatch):
    exe = tmp_path / "lceda-pro.exe"
    exe.write_text("fake", encoding="utf-8")
    version_file = tmp_path / "version"
    version_file.write_text("4.1.1", encoding="utf-8")
    client = _FakeCliClient()
    monkeypatch.setattr(client, "executable", lambda: exe)
    calls = []

    def fetch(**kwargs):
        calls.append(kwargs)
        return {"value": len(calls)}

    monkeypatch.setattr(client, "doc_api", fetch)
    backend = JlcedaDocsBackend(client=client, cache_dir=tmp_path / "cache")
    assert backend.get("PCB_Drc")["value"] == 1
    assert backend.get("api:PCB_Drc")["value"] == 1
    version_file.write_text("4.1.126", encoding="utf-8")
    assert backend.get("PCB_Drc")["value"] == 2
    restarted = JlcedaDocsBackend(client=client, cache_dir=tmp_path / "cache")
    assert restarted.get("PCB_Drc")["value"] == 2
    assert len(calls) == 2


def test_docs_index_memory_cache_and_mtime(tmp_path, monkeypatch):
    backend = JlcedaDocsBackend(client=_FakeCliClient(), cache_dir=tmp_path)
    assert backend.query("PCB_Drc")["total"] == 1
    with monkeypatch.context() as patch:
        patch.setattr(Path, "read_text", lambda *a, **kw: pytest.fail("Unexpected disk read"))
        assert backend.query("PCB_Drc")["total"] == 1
    path = tmp_path / "api_index.json"
    stamp = path.stat().st_mtime_ns
    path.write_text(json.dumps({"types": [{"name": "NewType"}]}), encoding="utf-8")
    os.utime(path, ns=(stamp + 1_000_000, stamp + 1_000_000))
    assert backend.query("NewType")["hits"][0]["name"] == "NewType"
    assert backend.status(refresh=True)["type_count"] == 3


@pytest.mark.parametrize("contents", ["invalid JSON", "[]", '{"docs": []}'])
def test_docs_detail_recovers_bad_cache(tmp_path, contents):
    (tmp_path / "docs_detail_cache.json").write_text(contents, encoding="utf-8")
    backend = JlcedaDocsBackend(client=_FakeCliClient(), cache_dir=tmp_path)
    assert backend.get("PCB_Drc")["class_name"] == "PCB_Drc"


def test_docs_get_forwards_options(adapter, monkeypatch):
    calls = []
    monkeypatch.setattr(
        adapter._docs_backend,
        "get",
        lambda doc_id, **kwargs: calls.append((doc_id, kwargs)) or {},
    )
    adapter._execute_docs_get(
        RequestEnvelope(
            operation="docs.get", payload={"id": "api:PCB_Drc", "max_chars": 0, "refresh": True}
        ),
        None,
    )
    assert calls == [("api:PCB_Drc", {"max_chars": 0, "refresh": True})]


def test_live_rejects_invalid_save_policy_before_cli(adapter):
    with pytest.raises(ValueError, match="save_policy"):
        adapter._execute_eda_live_patch(
            RequestEnvelope(
                operation="eda.live_patch", payload={"code": "return 1;", "save_policy": "invalid"}
            ),
            None,
        )
    assert adapter._client.calls == []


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

    # eda.live_patch receipt + retired rollback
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
    assert "rollback_kind" not in resp_patch.data
    assert resp_patch.data["source_disk_state"] == "unchanged"
    assert resp_patch.data["save_result"] == "not_saved"

    resp_rb = rt.execute(
        RequestEnvelope(
            operation="eda.rollback",
            target={"eda": "jlceda"},
            payload={"patch_id": resp_patch.data["patch_id"]},
            idempotency_key="idem-rollback-1",
        )
    )
    assert resp_rb.status == "failed"
    assert resp_rb.error["code"] == "unsupported_operation"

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

    with_welcome = _ExtClient(
        [
            {"sessionId": "welcome", "status": "alive", "origin": "user", "path": None},
            {"sessionId": "board", "status": "alive", "origin": "cli", "path": "Board.eprj2"},
        ]
    )
    active = install_extension(eext, client=with_welcome)
    assert active["session_id"] == "board" and active["script_loaded"]

    class Unloaded(_ExtClient):
        def invoke(self, *args, **kwargs):
            result = super().invoke(*args, **kwargs)
            result["value"]["script_loaded"] = False
            return result

    refused = install_extension(eext, session_id="board", client=Unloaded([]))
    assert not refused["ok"] and not refused["hot_reloaded"]
    assert "not loaded" in refused["error"]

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


@pytest.fixture
def adapter(tmp_path, monkeypatch):
    from jlceda_agent_bridge.runtime_server import JlcedaAdapter

    monkeypatch.setenv("JLCEDA_AGENT_DATA_DIR", str(tmp_path / "data"))
    return JlcedaAdapter(client=_FakeCliClient())


def test_copy_solve_code_and_timeouts(adapter, monkeypatch):
    calls = []
    monkeypatch.setattr(
        adapter._client,
        "invoke",
        lambda sid, code, **kw: calls.append((code, kw)) or {"value": 123},
    )
    opened = []
    monkeypatch.setattr(
        adapter._client, "open_session", lambda **kw: opened.append(kw) or {"sessionId": "test"}
    )
    result = adapter._execute_eda_copy_solve(
        RequestEnvelope(
            operation="eda.copy_solve",
            payload={
                "code": "return 123;",
                "args": {"x": 1},
                "max_runtime_seconds": 17,
                "stall_timeout_seconds": 3,
            },
        ),
        None,
    )
    assert result["task"] == "eval_js"
    assert result["value"] == 123
    assert calls == [("return 123;", {"args": {"x": 1}, "timeout": 17.0})]
    assert opened[0]["timeout"] == 17
    assert "not enforced" in result["warnings"][0]
    assert adapter._client.calls == [("close", "test", True)]


@pytest.mark.parametrize(
    "payload",
    [
        {"code": "return 1;", "task": "drc"},
        {"code": "return 1;", "task": "summary"},
        {"task": "eval_js"},
    ],
)
def test_copy_solve_rejects_conflict_before_side_effects(adapter, payload):
    with pytest.raises(ValueError):
        adapter._execute_eda_copy_solve(
            RequestEnvelope(operation="eda.copy_solve", payload=payload), None
        )
    assert adapter._client.calls == []


@pytest.mark.parametrize(
    "operation,payload,message",
    [
        (
            "eda.live_patch",
            {"branch_name": "branch", "code": "return 1;"},
            "single-design branch_name",
        ),
        ("eda.rollback", {"patch_id": "old"}, "rollback has been retired"),
    ],
)
def test_unsupported_operations_have_no_side_effects(
    adapter, monkeypatch, operation, payload, message
):
    from eda_bridge_runtime.errors import ExecutionError

    def forbidden(*args, **kwargs):
        pytest.fail("Session resolution must not occur")

    monkeypatch.setattr(adapter, "_resolve_or_open_session", forbidden)
    with pytest.raises(ExecutionError, match=message) as err:
        getattr(adapter, "_execute_" + operation.replace(".", "_"))(
            RequestEnvelope(operation=operation, payload=payload), None
        )
    assert err.value.code == "unsupported_operation"
    assert adapter._client.calls == []


@pytest.mark.parametrize("policy", [None, "user_approval", "agent_decided", "auto_save", "no_save"])
def test_live_save_receipt(adapter, policy):
    result = adapter._execute_eda_live_patch(
        RequestEnvelope(
            operation="eda.live_patch", payload={"code": "return 1;", "save_policy": policy}
        ),
        None,
    )
    assert result["save_policy"] == ("user_approval" if policy in {None, "no_save"} else policy)
    assert result["source_disk_state"] == "unknown"
    assert result["target_dirty"] is None
    assert result["save_result"] == "not_saved"
    assert "rollback_kind" not in result
    assert ("save_warning" in result) == (policy == "auto_save")
    assert len(adapter._client.calls) == 1


def test_live_failure_reports_partial_mutation(adapter, monkeypatch):
    from eda_bridge_runtime.errors import ExecutionError

    from jlceda_agent_bridge.cli_client import JlcedaCliError

    def fail(*args, **kwargs):
        raise JlcedaCliError("failed after editing", code="cli_failed")

    monkeypatch.setattr(adapter._client, "invoke", fail)
    with pytest.raises(ExecutionError) as err:
        adapter._execute_eda_live_patch(
            RequestEnvelope(operation="eda.live_patch", payload={"code": "mutate();"}), None
        )
    assert err.value.code == "cli_failed"
    assert err.value.evidence["partial_mutation_possible"] is True


def test_owned_cli_without_cancellation_scope(monkeypatch):
    from jlceda_agent_bridge.cli_client import JlcedaCliClient

    client = JlcedaCliClient()
    monkeypatch.setattr(client, "executable", lambda: Path(sys.executable))
    assert client.run_json(["-c", 'print(\'{"ok":true,"value":42}\')'])["value"] == 42


def test_owned_cli_cancellation_stops_process(monkeypatch):
    from eda_bridge_runtime.kernel import ExecutionError, cancellation_scope

    from jlceda_agent_bridge.cli_client import JlcedaCliClient

    spawned = []
    original = subprocess.Popen

    def track(*args, **kwargs):
        proc = original(*args, **kwargs)
        spawned.append(proc)
        return proc

    monkeypatch.setattr(subprocess, "Popen", track)
    client = JlcedaCliClient()
    monkeypatch.setattr(client, "executable", lambda: Path(sys.executable))
    with cancellation_scope(lambda: bool(spawned)), pytest.raises(ExecutionError) as err:
        client.run_json(["-c", "import time; time.sleep(60)"], timeout=20)
    assert err.value.code == "cancellation_requested"
    assert spawned[0].poll() is not None


def test_owned_cli_timeout_preserves_cli_error(monkeypatch):
    from jlceda_agent_bridge.cli_client import JlcedaCliClient, JlcedaCliError

    client = JlcedaCliClient()
    monkeypatch.setattr(client, "executable", lambda: Path(sys.executable))
    with pytest.raises(JlcedaCliError) as err:
        client.run_json(["-c", "import time; time.sleep(60)"], timeout=0.1)
    assert err.value.code == "timeout"
