"""Protocol v2 adapter and Fast/Exec dual-lane server for JLCEDA Pro / EasyEDA Pro."""

from __future__ import annotations

import json
import shutil
import sys
from collections.abc import Callable, Mapping
from contextlib import suppress
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from eda_bridge_runtime.adapter import Adapter, AdapterContext, AdapterResult
from eda_bridge_runtime.errors import ExecutionError
from eda_bridge_runtime.jobs import JobStore
from eda_bridge_runtime.kernel import emit_progress
from eda_bridge_runtime.ledger import ExecutionLedger
from eda_bridge_runtime.protocol import (
    ALL_BRIDGE_OPS,
    FAST_OPS_LIST,
    RequestEnvelope,
    ResponseEnvelope,
)
from eda_bridge_runtime.runtime import Runtime
from eda_bridge_runtime.service import DurableService
from eda_bridge_runtime.supervisor import run_job_worker
from eda_bridge_runtime.transport import serve_json_lines

from . import __version__
from .cli_client import JlcedaCliClient, JlcedaCliError
from .context_store import (
    get_context_refs,
    list_context_refs,
    read_context_ref,
    write_context_ref,
)
from .discovery import discover_jlceda_installations
from .docs_backend import JlcedaDocsBackend
from .paths import (
    contexts_dir,
    find_built_eext,
    isolated_runs_dir,
    patches_path,
)

_OPERATIONS: dict[str, dict[str, Any]] = {
    "bridge.info": {"handler": "_execute_bridge_info", "mutates": False},
    "context.list": {"handler": "_execute_context_list", "mutates": False},
    "context.get": {"handler": "_execute_context_get", "mutates": False},
    "docs.status": {"handler": "_execute_docs_status", "mutates": False},
    "docs.query": {"handler": "_execute_docs_query", "mutates": False},
    "docs.get": {"handler": "_execute_docs_get", "mutates": False},
    "docs.symbol": {"handler": "_execute_docs_symbol", "mutates": False},
    "job.status": {"handler": "_execute_job_status", "mutates": False},
    "job.cancel": {"handler": "_execute_job_cancel", "mutates": False},
    "eda.inspect": {"handler": "_execute_eda_inspect", "mutates": False},
    "eda.live_patch": {"handler": "_execute_eda_live_patch", "mutates": True},
    "eda.copy_solve": {"handler": "_execute_eda_copy_solve", "mutates": True},
    "eda.rollback": {"handler": "_execute_eda_rollback", "mutates": True},
}

_PROMPT_HINT = (
    "JLCEDA Pro / EasyEDA Pro bridge (Protocol v2). Resolve pasted "
    "[JLCEDA...](eda://c/<id>) refs via context.get and inspect official API docs via "
    "docs.* (backed by local `lceda-pro doc api` + `doc format`); use eda.inspect for "
    "read-only schematic/PCB/DRC/stackup/selection inspection via `lceda-pro invoke`, "
    "eda.run(mode='live') for bounded in-editor JS edits/highlights "
    "(project-wide auto-save is unsupported; "
    "save_policy is reported without triggering global save). Single-design branch_name "
    "and programmatic rollback are unsupported. Use eda.run(mode='copy_solve') for "
    "isolated project checks or code execution; code defaults to task='eval_js'."
)

_INSPECT_SUMMARY_JS = r"""
const out = {
  version: eda?.sys_Environment?.getEditorCurrentVersion?.() ?? null,
  isClient: eda?.sys_Environment?.isClient?.() ?? null,
  document: null,
  project: null,
  board: null,
  selection: [],
  counts: {},
};
try {
  out.document = await eda.dmt_SelectControl?.getCurrentDocumentInfo?.() ?? null;
} catch (e) {
  out.documentError = String(e);
}
try { out.project = await eda.dmt_Project?.getCurrentProjectInfo?.() ?? null; } catch (e) {}
try { out.board = await eda.dmt_Board?.getCurrentBoardInfo?.() ?? null; } catch (e) {}
const docType = out.document?.documentType;
if (docType === 1 || docType === 2 || docType === 8 || docType === 9) {
  try {
    const sel = await eda.sch_SelectControl?.getAllSelectedPrimitives?.() ?? [];
    out.selection = sel.slice(0, 50).map(p => ({
      id: p.getState_PrimitiveId?.() ?? null,
      type: p.getState_PrimitiveType?.() ?? null,
      designator: p.getState_Designator?.() ?? null,
      name: p.getState_Name?.() ?? null,
      supplierId: p.getState_SupplierId?.() ?? null,
      net: p.getState_Net?.() ?? null,
    }));
  } catch (e) { out.selectionError = String(e); }
  try {
    const comps = await eda.sch_PrimitiveComponent?.getAllPrimitiveId?.() ?? [];
    out.counts.components = comps.length;
  } catch (e) {}
} else if (docType === 3 || docType === 4) {
  try {
    const sel = await eda.pcb_SelectControl?.getAllSelectedPrimitives?.() ?? [];
    out.selection = sel.slice(0, 50).map(p => ({
      id: p.getState_PrimitiveId?.() ?? null,
      type: p.getState_PrimitiveType?.() ?? null,
      designator: p.getState_Designator?.() ?? null,
      name: p.getState_Name?.() ?? null,
      net: p.getState_Net?.() ?? null,
      layer: p.getState_Layer?.() ?? null,
    }));
  } catch (e) { out.selectionError = String(e); }
  try {
    const comps = await eda.pcb_PrimitiveComponent?.getAllPrimitiveId?.() ?? [];
    const nets = await eda.pcb_Net?.getAllNetsName?.() ?? [];
    out.counts.components = comps.length;
    out.counts.nets = nets.length;
  } catch (e) {}
}
try {
  const libRow = await eda.lib_SelectControl?.getSelectedLibraryRowInfo?.();
  if (libRow) out.selectedLibraryRow = libRow;
} catch (e) {}
return out;
"""

_INSPECT_DRC_JS = r"""
const doc = await eda.dmt_SelectControl?.getCurrentDocumentInfo?.() ?? null;
const docType = doc?.documentType;
if (docType === 3 || docType === 4) {
  const cached = await eda.pcb_Drc?.getDrcResult?.();
  if (cached && cached.state && cached.state !== 'notChecked') {
    return { domain: 'pcb', source: 'cached', result: cached };
  }
  const detailed = await eda.pcb_Drc?.checkDetailed?.({ includeGroups: true });
  return { domain: 'pcb', source: 'checkDetailed', result: detailed };
}
const schErrs = await eda.sch_Drc?.check?.(true, false, true) ?? [];
return { domain: 'sch', totalCount: schErrs.length, violations: schErrs.slice(0, 100) };
"""

_INSPECT_STACKUP_JS = r"""
const layers = await eda.pcb_Layer?.getAllLayers?.() ?? [];
const stackup = await eda.pcb_Layer?.getStackup?.() ?? null;
const cfgName = await eda.pcb_Layer?.getCurrentPhysicalStackingConfigurationName?.() ?? null;
const diffPairs = await eda.pcb_Drc?.getAllDifferentialPairs?.() ?? [];
const netClasses = await eda.pcb_Drc?.getAllNetClasses?.() ?? [];
return {
  layerCount: layers.length,
  stackupConfigName: cfgName,
  stackup,
  diffPairs,
  netClasses,
};
"""

_HIGHLIGHT_JS = r"""
const args = __CLI__.args || {};
const markers = Array.isArray(args.markers) ? args.markers : [];
const color = args.color || { r: 255, g: 59, b: 48, alpha: 1 };
const lineWidth = Number(args.lineWidth || 2);
const zoom = Boolean(args.zoom ?? true);
const tabId = args.tabId || undefined;
let markerResult = null;
if (markers.length > 0) {
  markerResult = await eda.dmt_EditorControl.generateIndicatorMarkers(
    markers, color, lineWidth, zoom, tabId
  );
}
let crossProbeResult = null;
if (args.components || args.pins || args.nets) {
  const doc = await eda.dmt_SelectControl?.getCurrentDocumentInfo?.();
  if (doc?.documentType === 3 || doc?.documentType === 4) {
    crossProbeResult = await eda.pcb_SelectControl?.doCrossProbeSelect?.(
      args.components, args.pins, args.nets, true, true
    );
  } else {
    crossProbeResult = eda.sch_SelectControl?.doCrossProbeSelect?.(
      args.components, args.pins, args.nets, true, true
    );
  }
}
return { markerResult, crossProbeResult };
"""

_CLEAR_MARKERS_JS = r"""
const args = __CLI__.args || {};
const removed = await eda.dmt_EditorControl.removeIndicatorMarkers(args.tabId || undefined);
return { removed };
"""


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _prune_oldest_dirs(root: Path, *, keep: int = 3) -> None:
    try:
        dirs = [p for p in root.iterdir() if p.is_dir()]
    except OSError:
        return
    if len(dirs) <= keep:
        return
    dirs.sort(key=lambda p: p.stat().st_mtime, reverse=True)
    for stale in dirs[keep:]:
        shutil.rmtree(stale, ignore_errors=True)


class JlcedaAdapter(Adapter):
    """Protocol v2 adapter implementing the 13 canonical operations for JLCEDA Pro."""

    name = "jlceda-agent-bridge"
    version = __version__

    def __init__(
        self,
        *,
        client: JlcedaCliClient | None = None,
        contexts_path: Path | None = None,
        runtime_path: Path | None = None,
        docs_cache_path: Path | None = None,
        installations_fn: Callable[[], list[Any]] | None = None,
    ) -> None:
        self._client = client or JlcedaCliClient()
        self._contexts_path = contexts_path
        self._runtime_path = runtime_path
        eff_docs_cache = docs_cache_path or (
            (runtime_path / "docs_cache") if runtime_path else None
        )
        self._docs_backend = JlcedaDocsBackend(
            client=self._client,
            cache_dir=eff_docs_cache,
        )
        self._installations_fn = installations_fn or discover_jlceda_installations

    def _effective_contexts_dir(self) -> Path:
        return (
            self._contexts_path if self._contexts_path is not None else contexts_dir(ensure=False)
        )

    def _effective_patches_path(self) -> Path:
        if self._runtime_path is not None:
            return self._runtime_path / "patches.json"
        return patches_path(ensure=True)

    def _record_patch(self, patch_id: str, record: dict[str, Any]) -> None:
        pp = self._effective_patches_path()
        pp.parent.mkdir(parents=True, exist_ok=True)
        existing: dict[str, Any] = {}
        if pp.is_file():
            with suppress(OSError, ValueError):
                loaded = json.loads(pp.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    existing = loaded
        existing[patch_id] = record
        pp.write_text(json.dumps(existing, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    def _load_patch(self, patch_id: str) -> dict[str, Any] | None:
        pp = self._effective_patches_path()
        if not pp.is_file():
            return None
        with suppress(OSError, ValueError):
            loaded = json.loads(pp.read_text(encoding="utf-8"))
            if isinstance(loaded, dict) and isinstance(loaded.get(patch_id), dict):
                return loaded[patch_id]
        return None

    def capabilities(self, target: dict[str, Any] | None = None) -> dict[str, Any]:
        del target
        return {
            "bridge": self.name,
            "version": self.version,
            "eda": "jlceda",
            "operations": sorted(ALL_BRIDGE_OPS),
            "fast_ops": list(FAST_OPS_LIST),
            "prompt_hint": _PROMPT_HINT,
            "supports_live_edit": True,
            "supports_copy_solve": True,
            "supports_docs": True,
            "supports_copy_for_ai": True,
        }

    def execute(self, request: RequestEnvelope, context: AdapterContext) -> AdapterResult:
        op_meta = _OPERATIONS.get(request.operation)
        if op_meta is None:
            raise ExecutionError(
                f"Unsupported operation for jlceda-agent-bridge: {request.operation}",
                code="unsupported_operation",
            )
        handler = getattr(self, op_meta["handler"])
        try:
            result = handler(request, context)
        except JlcedaCliError as exc:
            return AdapterResult(
                status="failed",
                result={},
                error={"code": exc.code, "message": str(exc), "details": exc.details},
            )
        except (ExecutionError, ValueError):
            raise
        except Exception as exc:
            return AdapterResult(
                status="failed",
                result={},
                error={"code": "internal_error", "message": str(exc)},
            )
        return AdapterResult(status="completed", result=result)

    # ── Fast Lane Operations ────────────────────────────────────────────

    def _execute_bridge_info(
        self, request: RequestEnvelope, context: AdapterContext
    ) -> dict[str, Any]:
        del request, context
        installs = [
            inst.to_dict() if hasattr(inst, "to_dict") else dict(inst)
            for inst in self._installations_fn()
        ]
        all_sessions: list[dict[str, Any]] = []
        cli_doctor: dict[str, Any] | None = None
        if installs:
            with suppress(JlcedaCliError):
                all_sessions = self._client.list_sessions(timeout=8.0)
            with suppress(JlcedaCliError):
                cli_doctor = self._client.doctor(timeout=8.0)
        active_sessions = [
            s
            for s in all_sessions
            if str(s.get("status") or "").strip().lower() not in {"closed", "aborted", "exited"}
        ]
        eext = find_built_eext()
        return {
            "bridge": self.name,
            "version": self.version,
            "bridge_version": self.version,
            "eda": "jlceda",
            "prompt_hint": _PROMPT_HINT,
            "installations": installs,
            "sessions": active_sessions,
            "closed_sessions_count": len(all_sessions) - len(active_sessions),
            "cli_doctor": cli_doctor,
            "contexts_dir": str(self._effective_contexts_dir()),
            "extension_eext": str(eext) if eext else None,
            "operations": sorted(_OPERATIONS.keys()),
        }

    def _execute_context_list(
        self, request: RequestEnvelope, context: AdapterContext
    ) -> dict[str, Any]:
        del context
        limit = int((request.payload or {}).get("limit") or 20)
        items = list_context_refs(limit=limit, store_dir=self._effective_contexts_dir())
        latest_id = str(items[0].get("id") or "") if items else ""
        return {"contexts": items, "count": len(items), "latest_id": latest_id}

    def _execute_context_get(
        self, request: RequestEnvelope, context: AdapterContext
    ) -> dict[str, Any]:
        del context
        payload = request.payload or {}
        refs = payload.get("ids")
        if refs is None:
            refs = payload.get("refs")
        if refs is None and payload.get("id"):
            refs = [str(payload["id"])]
        if isinstance(refs, str):
            refs = [refs]
        found, missing = get_context_refs(
            list(refs or ()), store_dir=self._effective_contexts_dir()
        )
        return {"contexts": {str(item["id"]): item for item in found}, "missing": missing}

    def _execute_docs_status(
        self, request: RequestEnvelope, context: AdapterContext
    ) -> dict[str, Any]:
        del context
        refresh = bool((request.payload or {}).get("refresh", False))
        return self._docs_backend.status(refresh=refresh)

    def _execute_docs_query(
        self, request: RequestEnvelope, context: AdapterContext
    ) -> dict[str, Any]:
        del context
        payload = request.payload or {}
        q = str(payload.get("query") or payload.get("q") or "").strip()
        limit = int(payload.get("limit") or 12)
        return self._docs_backend.query(q, limit=limit)

    def _execute_docs_get(
        self, request: RequestEnvelope, context: AdapterContext
    ) -> dict[str, Any]:
        del context
        payload = request.payload or {}
        doc_id = str(
            payload.get("path")
            or payload.get("id")
            or payload.get("doc_id")
            or payload.get("symbol")
            or ""
        )
        return self._docs_backend.get(
            doc_id,
            refresh=bool(payload.get("refresh", False)),
            max_chars=payload.get("max_chars"),
        )

    def _execute_docs_symbol(
        self, request: RequestEnvelope, context: AdapterContext
    ) -> dict[str, Any]:
        del context
        payload = request.payload or {}
        symbol = str(payload.get("symbol") or payload.get("name") or payload.get("query") or "")
        return self._docs_backend.symbol(symbol)

    def _execute_job_status(
        self, request: RequestEnvelope, context: AdapterContext
    ) -> dict[str, Any]:
        del context
        return {
            "job_id": (request.payload or {}).get("job_id"),
            "status": "unknown",
            "note": "Managed by DurableService job store.",
        }

    def _execute_job_cancel(
        self, request: RequestEnvelope, context: AdapterContext
    ) -> dict[str, Any]:
        del context
        return {
            "job_id": (request.payload or {}).get("job_id"),
            "cancelled": False,
            "note": "Managed by DurableService job store.",
        }

    # ── Session Helper ──────────────────────────────────────────────────

    def _resolve_or_open_session(
        self,
        payload: Mapping[str, Any],
        target: Mapping[str, Any],
    ) -> tuple[str, bool]:
        """Return ``(session_id, should_close_after)``."""
        explicit = str(payload.get("session_id") or target.get("session_id") or "").strip()
        if explicit:
            return explicit, False
        sessions = self._client.list_sessions()
        active_sessions = [
            s
            for s in sessions
            if str(s.get("status") or "").strip().lower() not in {"closed", "aborted", "exited"}
        ]
        if active_sessions:
            first = active_sessions[0]
            sid = str(first.get("sessionId") or first.get("id") or "").strip()
            if sid:
                return sid, False
        project_path = str(payload.get("project_path") or target.get("project_path") or "").strip()
        opened = self._client.open_session(
            path=project_path or None,
            headless=bool(payload.get("headless", True)),
        )
        sid = str(opened.get("sessionId") or opened.get("id") or "").strip()
        if not sid:
            raise JlcedaCliError(
                "No open JLCEDA Pro session found and headless open returned no sessionId.",
                code="no_session",
                details={"open_result": opened},
            )
        return sid, True

    # ── Exec Lane Operations ────────────────────────────────────────────

    def _execute_eda_inspect(
        self, request: RequestEnvelope, context: AdapterContext
    ) -> dict[str, Any]:
        del context
        payload = request.payload or {}
        target = request.target or {}
        raw_code = str(payload.get("code") or "").strip()
        default_action = "eval_js" if raw_code else "summary"
        action = str(payload.get("action") or default_action).strip().lower()

        if action == "context_ref" and payload.get("context_id"):
            rec = read_context_ref(
                str(payload["context_id"]), store_dir=self._effective_contexts_dir()
            )
            return {"action": action, "context": rec}

        sid, should_close = self._resolve_or_open_session(payload, target)
        try:
            if action == "drc":
                inv = self._client.invoke(sid, _INSPECT_DRC_JS)
            elif action == "stackup":
                inv = self._client.invoke(sid, _INSPECT_STACKUP_JS)
            elif action == "eval_js":
                if not raw_code:
                    raise ExecutionError("action='eval_js' requires non-empty payload.code")
                inv = self._client.invoke(sid, raw_code, args=payload.get("args"))
            else:
                inv = self._client.invoke(sid, _INSPECT_SUMMARY_JS)
            result: dict[str, Any] = {
                "action": action,
                "session_id": sid,
                "ephemeral_session": should_close,
                "value": inv.get("value"),
                "logs": inv.get("logs", []),
                "duration_ms": inv.get("durationMs"),
            }
            if payload.get("capture_context"):
                val = inv.get("value") if isinstance(inv.get("value"), dict) else {}
                doc = val.get("document") if isinstance(val.get("document"), dict) else {}
                sel = val.get("selection") if isinstance(val.get("selection"), list) else []
                stored = write_context_ref(
                    {
                        "eda": "jlceda",
                        "scope": "selection" if sel else "design",
                        "target": {
                            "eda": "jlceda",
                            "session_id": sid,
                            "document_uuid": doc.get("uuid"),
                            "document_type": doc.get("documentType"),
                            "tab_id": doc.get("tabId"),
                            "eda_version": val.get("version"),
                        },
                        "selection": sel,
                        "details": val,
                    },
                    store_dir=self._effective_contexts_dir(),
                )
                result["captured_context"] = stored
            return result
        finally:
            if should_close:
                with suppress(Exception):
                    self._client.close_session(sid, destroy=True)

    def _execute_eda_live_patch(
        self, request: RequestEnvelope, context: AdapterContext
    ) -> dict[str, Any]:
        del context
        payload = request.payload or {}
        if payload.get("branch_name"):
            raise ExecutionError(
                "unsupported_operation",
                "JLCEDA Pro does not support single-design branch_name; "
                "use mode='copy_solve' for isolated project copies.",
            )
        target = request.target or {}
        save_policy = str(payload.get("save_policy") or "user_approval")
        if save_policy == "no_save":
            save_policy = "user_approval"
        if save_policy not in {"user_approval", "agent_decided", "auto_save"}:
            raise ValueError("save_policy must be 'user_approval', 'agent_decided', or 'auto_save'")
        patch_id = str(payload.get("patch_id") or f"patch_{request.request_id[-8:]}")
        action = str(payload.get("action") or "eval_js").strip().lower()
        code = str(payload.get("code") or "").strip()
        if action not in {"highlight", "clear_markers"} and not code:
            raise ValueError(
                "eda.live_patch requires payload.code or action='highlight'|'clear_markers'"
            )
        receipt = {
            "save_policy": save_policy,
            # Arbitrary JS may save explicitly; the CLI exposes no reliable disk/dirty probe.
            "source_disk_state": "unchanged"
            if action in {"highlight", "clear_markers"}
            else "unknown",
            "target_dirty": None,
            "save_result": "not_saved",
        }
        if save_policy == "auto_save":
            receipt["save_warning"] = (
                "JLCEDA saves at project scope; automatic project-wide saving is not verified "
                "and was not triggered. Explicit saves inside user code cannot be tracked."
            )
        sid, should_close = self._resolve_or_open_session(payload, target)
        try:
            if action == "highlight":
                inv = self._client.invoke(sid, _HIGHLIGHT_JS, args=payload)
            elif action == "clear_markers":
                inv = self._client.invoke(sid, _CLEAR_MARKERS_JS, args=payload)
            else:
                inv = self._client.invoke(sid, code, args=payload.get("args"))
            patch_meta = {
                "patch_id": patch_id,
                "session_id": sid,
                "action": action,
                "applied_at": _utc_now(),
                **receipt,
            }
            self._record_patch(patch_id, patch_meta)
            return {
                **patch_meta,
                "value": inv.get("value"),
                "logs": inv.get("logs", []),
                "duration_ms": inv.get("durationMs"),
            }
        except ExecutionError as exc:
            exc.evidence.update(partial_mutation_possible=True)
            raise
        except Exception as exc:
            raise ExecutionError(
                getattr(exc, "code", "execution_failed"),
                str(exc),
                uncertain=True,
                evidence={"partial_mutation_possible": True, **getattr(exc, "details", {})},
            ) from exc
        finally:
            if should_close:
                with suppress(Exception):
                    self._client.close_session(sid, destroy=True)

    def _execute_eda_copy_solve(
        self, request: RequestEnvelope, context: AdapterContext
    ) -> dict[str, Any]:
        payload = request.payload or {}
        target = request.target or {}
        patch_id = str(payload.get("patch_id") or f"run_{request.request_id[-8:]}")
        project_path_raw = str(
            payload.get("project_path") or target.get("project_path") or ""
        ).strip()
        isolate_copy = bool(payload.get("isolate_copy", True))
        raw_code = str(payload.get("code") or "").strip()
        task_kind = str(payload.get("task") or ("eval_js" if raw_code else "drc")).strip().lower()
        if raw_code and task_kind != "eval_js":
            raise ValueError("Non-empty code requires task='eval_js'; conflicting task supplied")
        if task_kind == "eval_js" and not raw_code:
            raise ValueError("task='eval_js' requires non-empty code")
        timeout_options = {}
        if payload.get("max_runtime_seconds") is not None:
            timeout_options["timeout"] = float(payload["max_runtime_seconds"])
            if timeout_options["timeout"] <= 0:
                raise ValueError("max_runtime_seconds must be positive")
        warnings = []
        if payload.get("stall_timeout_seconds") is not None:
            warnings.append(
                "stall_timeout_seconds is not enforced: JLCEDA CLI exposes no reliable "
                "solver heartbeat; only the CLI runtime timeout is enforced."
            )

        emit_progress({"phase": "preparing", "percent": 10, "message": f"Preparing {task_kind}"})
        work_project: Path | None = None
        run_root = isolated_runs_dir(ensure=True) / patch_id
        if project_path_raw:
            src = Path(project_path_raw).expanduser().resolve()
            if not src.exists():
                raise ExecutionError("not_found", f"Project path does not exist: {src}")
            if isolate_copy:
                run_root.mkdir(parents=True, exist_ok=True)
                dest = run_root / src.name
                if src.is_dir():
                    shutil.copytree(src, dest, dirs_exist_ok=True)
                else:
                    shutil.copy2(src, dest)
                work_project = dest
                _prune_oldest_dirs(isolated_runs_dir(ensure=True), keep=5)
            else:
                work_project = src

        emit_progress({"phase": "opening", "percent": 30, "message": "Opening headless JLCEDA"})
        opened = self._client.open_session(path=work_project, headless=True, **timeout_options)
        sid = str(opened.get("sessionId") or opened.get("id") or "").strip()
        if not sid:
            raise JlcedaCliError("Headless JLCEDA open returned no sessionId", code="open_failed")
        try:
            emit_progress({"phase": "running", "percent": 60, "message": f"Running {task_kind}"})
            if task_kind == "eval_js" and payload.get("code"):
                inv = self._client.invoke(
                    sid, str(payload["code"]), args=payload.get("args"), **timeout_options
                )
            elif task_kind == "stackup":
                inv = self._client.invoke(sid, _INSPECT_STACKUP_JS, **timeout_options)
            elif task_kind == "summary":
                inv = self._client.invoke(sid, _INSPECT_SUMMARY_JS, **timeout_options)
            else:
                inv = self._client.invoke(sid, _INSPECT_DRC_JS, **timeout_options)
            emit_progress({"phase": "completed", "percent": 100, "message": "Done"})
            return {
                "patch_id": patch_id,
                "task": task_kind,
                "warnings": warnings,
                "isolated": isolate_copy and work_project is not None,
                "work_project": str(work_project) if work_project else None,
                "value": inv.get("value"),
                "logs": inv.get("logs", []),
                "duration_ms": inv.get("durationMs"),
            }
        finally:
            with suppress(Exception):
                self._client.close_session(sid, destroy=True)

    def _execute_eda_rollback(
        self, request: RequestEnvelope, context: AdapterContext
    ) -> dict[str, Any]:
        raise ExecutionError(
            "unsupported_operation",
            "In-place programmatic rollback has been retired for JLCEDA Pro.",
        )


def build_runtime(
    ledger_path: str | Path,
    *,
    client: JlcedaCliClient | None = None,
    contexts_path: Path | None = None,
    runtime_path: Path | None = None,
    installations_fn: Callable[[], list[Any]] | None = None,
) -> Runtime:
    ledger_p = Path(ledger_path)
    eff_runtime_dir = runtime_path if runtime_path is not None else ledger_p.parent
    runtime = Runtime(
        ExecutionLedger(ledger_p),
        resource_path=eff_runtime_dir / "resources.sqlite3",
    )
    adapter = JlcedaAdapter(
        client=client,
        contexts_path=contexts_path,
        runtime_path=eff_runtime_dir,
        installations_fn=installations_fn,
    )
    for key in ("jlceda", "jlceda-pro", "easyeda", "easyeda-pro", "lceda", "lceda-pro", ""):
        runtime.register(key, adapter)
    return runtime


class JlcedaDurableService(DurableService):
    """Protocol v2 durable service: only ``eda.copy_solve`` detaches to a worker."""

    def prepare_request(self, request: RequestEnvelope) -> RequestEnvelope:
        target = dict(request.target or {})
        if not target.get("eda") and not target.get("bridge"):
            target["eda"] = "jlceda"
        payload = dict(request.payload or {})
        op = request.operation
        if op == "eda.run":
            mode = str(payload.get("mode") or "live").strip().lower()
            if mode == "live":
                op = "eda.live_patch"
            elif mode == "background":
                op = "eda.copy_solve"
                payload["isolate_copy"] = False
            else:
                op = "eda.copy_solve"
                payload.setdefault("isolate_copy", True)
        if op == "eda.copy_solve":
            payload["patch_id"] = str(payload.get("patch_id") or f"run_{request.request_id[-8:]}")
        return RequestEnvelope(
            protocol=request.protocol,
            request_id=request.request_id,
            operation=op,
            target=target,
            payload=payload,
            timeout_seconds=request.timeout_seconds,
            idempotency_key=request.idempotency_key,
            created_at=request.created_at,
        )

    def should_detach(self, request: RequestEnvelope) -> bool:
        return request.operation == "eda.copy_solve"


def serve(
    ledger_path: str | Path,
    input_stream: Any,
    output_stream: Any,
    *,
    jobs_path: str | Path | None = None,
    contexts_path: Path | None = None,
    client: JlcedaCliClient | None = None,
) -> None:
    ledger_p = Path(ledger_path)
    jobs_p = Path(jobs_path) if jobs_path is not None else (ledger_p.parent / "jobs.sqlite3")
    rt_dir = ledger_p.parent

    def _factory(path: Path) -> Runtime:
        return build_runtime(
            path,
            client=client,
            contexts_path=contexts_path,
            runtime_path=rt_dir,
        )

    def _worker_cmd(request: RequestEnvelope, job_id: str) -> list[str]:
        del request
        return [
            sys.executable,
            "-m",
            "jlceda_agent_bridge",
            "runtime",
            "worker",
            "--jobs",
            str(jobs_p),
            "--ledger",
            str(ledger_p),
            "--job-id",
            job_id,
        ]

    service = JlcedaDurableService(
        jobs_p,
        ledger_p,
        runtime_factory=_factory,
        worker_command=_worker_cmd,
        resource_path=rt_dir / "resources.sqlite3",
    )
    serve_json_lines(
        input_stream,
        output_stream,
        service.handle,
        bridge="jlceda",
        bridge_version=__version__,
        fast_ops=FAST_OPS_LIST,
    )


def run_worker(jobs_path: str | Path, ledger_path: str | Path, job_id: str) -> ResponseEnvelope:
    return run_job_worker(
        JobStore(jobs_path, resource_path=Path(ledger_path).parent / "resources.sqlite3"),
        job_id,
        build_runtime(ledger_path).execute,
    )
