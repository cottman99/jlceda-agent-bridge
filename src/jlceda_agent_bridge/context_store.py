"""Pure-stdlib atomic ``eda.context-ref/v1`` store for JLCEDA Agent Bridge."""

from __future__ import annotations

import copy
import json
import os
import re
import secrets
import socket
import urllib.parse
from collections.abc import Mapping, Sequence
from contextlib import suppress
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .paths import contexts_dir

CONTEXT_REF_SCHEMA = "eda.context-ref/v1"
DEFAULT_MCP_SERVER_NAME = "eda-bridge-runtime"
DEFAULT_COPY_LINK_FORMAT = "mcp-resource"
VALID_COPY_LINK_FORMATS: tuple[str, ...] = ("mcp-resource", "eda", "at")
VALID_SCOPES: frozenset[str] = frozenset(
    {"selection", "design", "workspace", "project", "branch", "dds"}
)

CONTEXT_ID_RE = re.compile(r"^[a-z0-9]{6,16}$")
EDA_LINK_RE = re.compile(r"\[([^\]\n]+)\]\((eda://c/([a-z0-9]{6,16}))\)")
MCP_RESOURCE_LINK_RE = re.compile(
    r"\[([^\]\n]+)\]\((mcp-resource://([^/\s)]+)/([^\s)?]+)(?:\?[^\s)]*)?)\)"
)
MCP_RESOURCE_URI_RE = re.compile(r"\bmcp-resource://([^/\s)]+)/([^\s)?]+)(?:\?[^\s)]*)?")
AT_MENTION_URI_RE = re.compile(
    r"(?:^|[\s\u3002\u3001\uFF0C\uFF1F\uFF01])@([^\s:]+):(eda://c/[a-z0-9]{6,16})\b"
)

RING_KEEP = 200
RING_PRUNE_THRESHOLD = 220


def utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def mint_context_id() -> str:
    return secrets.token_hex(3)


def default_mcp_server_name() -> str:
    raw = os.environ.get("EDA_MCP_SERVER_NAME", "").strip()
    return raw or DEFAULT_MCP_SERVER_NAME


def default_copy_link_format() -> str:
    raw = os.environ.get("EDA_COPY_LINK_FORMAT", "").strip().lower()
    return raw if raw in VALID_COPY_LINK_FORMATS else DEFAULT_COPY_LINK_FORMAT


def _sanitize_label(label: str) -> str:
    text = str(label or "").strip()
    text = text.replace("]", ")").replace("\r", " ").replace("\n", " ").strip()
    return text or "JLCEDA"


def format_selection_summary(selection: Sequence[Any]) -> str:
    names: list[str] = []
    for item in selection:
        if isinstance(item, Mapping):
            name = str(item.get("name") or item.get("id") or item.get("kind") or "").strip()
        else:
            name = str(item or "").strip()
        if name:
            names.append(name)
    if not names:
        return ""
    if len(names) <= 3:
        return ",".join(names)
    return f"{names[0]},{names[1]} +{len(names) - 2}"


def build_context_label(
    eda_prefix: str,
    design_or_doc: str,
    *,
    selection_summary: str = "",
    host: str | None = None,
) -> str:
    prefix = str(eda_prefix or "JLCEDA").strip()
    if host and str(host).strip():
        prefix = f"{prefix}@{str(host).strip()}"
    parts = [prefix, str(design_or_doc or "design").strip()]
    if selection_summary and str(selection_summary).strip():
        parts.append(str(selection_summary).strip())
    return " · ".join(parts)


def format_copy_link(
    context_id: str,
    label: str | None = None,
    *,
    fmt: str | None = None,
    server_name: str | None = None,
) -> str:
    cid = str(context_id or "").strip().lower()
    if not CONTEXT_ID_RE.fullmatch(cid):
        raise ValueError(f"invalid context id: {context_id!r}")
    eff_label = _sanitize_label(label or f"JLCEDA · {cid}")
    clean_uri = f"eda://c/{cid}"
    eff_fmt = (fmt or default_copy_link_format()).strip().lower()
    if eff_fmt not in VALID_COPY_LINK_FORMATS:
        eff_fmt = DEFAULT_COPY_LINK_FORMAT
    eff_server = (server_name or default_mcp_server_name()).strip() or DEFAULT_MCP_SERVER_NAME
    if eff_fmt == "eda":
        return f"[{eff_label}]({clean_uri})"
    if eff_fmt == "at":
        return f"@{eff_server}:{clean_uri}"
    enc_server = urllib.parse.quote(eff_server, safe="")
    enc_uri = urllib.parse.quote(clean_uri, safe="")
    return f"[{eff_label}](mcp-resource://{enc_server}/{enc_uri})"


def extract_context_id(raw: str) -> str | None:
    text = str(raw or "").strip()
    if not text:
        return None
    if CONTEXT_ID_RE.fullmatch(text.lower()):
        return text.lower()
    for pat, group_idx in (
        (EDA_LINK_RE, 3),
        (MCP_RESOURCE_LINK_RE, 4),
        (MCP_RESOURCE_URI_RE, 2),
        (AT_MENTION_URI_RE, 2),
    ):
        m = pat.search(text)
        if m:
            inner = urllib.parse.unquote(m.group(group_idx)).strip()
            if inner.startswith("eda://c/"):
                inner = inner[len("eda://c/") :]
            if CONTEXT_ID_RE.fullmatch(inner.lower()):
                return inner.lower()
    m = re.search(r"\beda://c/([a-z0-9]{6,16})\b", text, re.I)
    return m.group(1).lower() if m else None


def normalize_context_ref(payload: Mapping[str, Any]) -> dict[str, Any]:
    """Validate and normalize an ``eda.context-ref/v1`` payload."""
    data = copy.deepcopy(dict(payload))
    cid = str(data.get("id") or "").strip().lower()
    if not CONTEXT_ID_RE.fullmatch(cid):
        cid = mint_context_id()
    data["schema"] = CONTEXT_REF_SCHEMA
    data["id"] = cid
    data["uri"] = f"eda://c/{cid}"
    data["eda"] = str(data.get("eda") or "jlceda").strip().lower() or "jlceda"
    scope = str(data.get("scope") or "selection").strip().lower()
    data["scope"] = scope if scope in VALID_SCOPES else "selection"
    target = data.get("target")
    target_dict = dict(target) if isinstance(target, Mapping) else {}
    data["target"] = target_dict
    selection = data.get("selection")
    data["selection"] = (
        list(selection)
        if isinstance(selection, Sequence) and not isinstance(selection, (str, bytes))
        else []
    )
    data["hostname"] = str(data.get("hostname") or socket.gethostname() or "localhost").strip()
    data["eda_version"] = data.get("eda_version") or target_dict.get("eda_version")
    data["workspace_or_project"] = str(
        data.get("workspace_or_project")
        if isinstance(data.get("workspace_or_project"), str)
        else (
            target_dict.get("project_name")
            or target_dict.get("project_uuid")
            or target_dict.get("board_name")
            or ""
        )
    )
    data["design_or_cellview"] = str(
        data.get("design_or_cellview")
        if isinstance(data.get("design_or_cellview"), str)
        else (
            target_dict.get("document_name")
            or target_dict.get("board_name")
            or target_dict.get("document_uuid")
            or ""
        )
    )
    data["editor"] = data.get("editor") or target_dict.get("editor")
    sess = data.get("session")
    data["session"] = dict(sess) if isinstance(sess, Mapping) else dict(target_dict)
    branch_items = data.get("branch_items")
    data["branch_items"] = (
        [str(x) for x in branch_items]
        if isinstance(branch_items, Sequence) and not isinstance(branch_items, (str, bytes))
        else []
    )
    data.setdefault("bbox_uu", None)
    rev = data.get("revision")
    data["revision"] = dict(rev) if isinstance(rev, Mapping) else None
    if not str(data.get("label") or "").strip():
        doc_name = str(data["design_or_cellview"] or data["workspace_or_project"] or "design")
        data["label"] = build_context_label(
            "JLCEDA",
            doc_name,
            selection_summary=format_selection_summary(data["selection"]),
        )
    else:
        data["label"] = _sanitize_label(str(data["label"]))
    data["markdown"] = f"[{data['label']}](eda://c/{cid})"
    data["captured_at"] = str(data.get("captured_at") or utc_now())
    return data


def _prune_ring(store_dir: Path) -> None:
    files = sorted(
        (p for p in store_dir.glob("*.json") if p.is_file()),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    if len(files) <= RING_PRUNE_THRESHOLD:
        return
    for stale in files[RING_KEEP:]:
        with suppress(OSError):
            stale.unlink()


def write_context_ref(
    payload: Mapping[str, Any],
    *,
    store_dir: Path | None = None,
) -> dict[str, Any]:
    """Atomically persist one ``eda.context-ref/v1`` JSON file."""
    target_dir = store_dir if store_dir is not None else contexts_dir(ensure=True)
    target_dir.mkdir(parents=True, exist_ok=True)
    norm = normalize_context_ref(payload)
    dest = target_dir / f"{norm['id']}.json"
    tmp = target_dir / f".{norm['id']}.{os.getpid()}.tmp"
    tmp.write_text(json.dumps(norm, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, dest)
    _prune_ring(target_dir)
    return norm


def read_context_ref(
    ref_or_id: str,
    *,
    store_dir: Path | None = None,
) -> dict[str, Any] | None:
    cid = extract_context_id(ref_or_id)
    if not cid:
        return None
    target_dir = store_dir if store_dir is not None else contexts_dir(ensure=False)
    fp = target_dir / f"{cid}.json"
    if not fp.is_file():
        return None
    try:
        data = json.loads(fp.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except (OSError, ValueError):
        return None


def list_context_refs(
    *,
    limit: int = 20,
    store_dir: Path | None = None,
) -> list[dict[str, Any]]:
    target_dir = store_dir if store_dir is not None else contexts_dir(ensure=False)
    if not target_dir.is_dir():
        return []
    files = sorted(
        (p for p in target_dir.glob("*.json") if p.is_file()),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    items: list[dict[str, Any]] = []
    for fp in files:
        if len(items) >= max(1, int(limit)):
            break
        try:
            data = json.loads(fp.read_text(encoding="utf-8"))
            if isinstance(data, dict) and data.get("id"):
                items.append(data)
        except (OSError, ValueError):
            continue
    return items


def get_context_refs(
    refs: Sequence[str],
    *,
    store_dir: Path | None = None,
) -> tuple[list[dict[str, Any]], list[str]]:
    found: list[dict[str, Any]] = []
    missing: list[str] = []
    seen: set[str] = set()
    for raw in refs:
        cid = extract_context_id(raw)
        if not cid:
            missing.append(str(raw))
            continue
        if cid in seen:
            continue
        seen.add(cid)
        rec = read_context_ref(cid, store_dir=store_dir)
        if rec is None:
            missing.append(cid)
        else:
            found.append(rec)
    return found, missing
