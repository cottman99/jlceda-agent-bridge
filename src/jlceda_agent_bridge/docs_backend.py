"""Local documentation backend powered by ``lceda-pro doc api`` and ``doc format``."""

from __future__ import annotations

import json
import os
import re
import uuid
from contextlib import suppress
from copy import deepcopy
from pathlib import Path
from typing import Any

from .cli_client import JlcedaCliClient, JlcedaCliError
from .discovery import _read_version_from_root
from .paths import docs_cache_dir


class JlcedaDocsBackend:
    """Fast local JLCEDA Pro API & eprj3 format documentation retriever with disk cache."""

    def __init__(
        self,
        *,
        client: JlcedaCliClient | None = None,
        cache_dir: Path | None = None,
    ) -> None:
        self._client = client or JlcedaCliClient()
        self._cache_dir = cache_dir
        self._memory_cache: dict[Path, tuple[tuple[int, int], dict[str, Any]]] = {}
        self._installation_stamp: tuple[Any, ...] | None = None
        self._installation_key: str | None = None

    @staticmethod
    def _stamp(path: Path) -> tuple[int, int]:
        stat = path.stat()
        return stat.st_mtime_ns, stat.st_size

    def _read_cache(self, path: Path) -> dict[str, Any]:
        with suppress(OSError, ValueError):
            stamp = self._stamp(path)
            memory = self._memory_cache.get(path)
            if memory is not None and memory[0] == stamp:
                return memory[1]
            payload = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(payload, dict):
                self._memory_cache[path] = stamp, payload
                return payload
        self._memory_cache.pop(path, None)
        return {}

    def _write_cache(self, path: Path, payload: dict[str, Any]) -> None:
        with suppress(OSError):
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_name(f"{path.name}.{os.getpid()}.{uuid.uuid4().hex[:8]}.tmp")
            tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
            os.replace(tmp, path)
            self._memory_cache[path] = self._stamp(path), payload

    def _installed_version_key(self) -> str:
        # No CLI process is needed, including on a warm detail-cache hit.
        exe = self._client.executable().resolve()
        paths = (exe, exe.parent / "resources/app/package.json", exe.parent / "version")
        stamps = []
        for path in paths:
            stamp = None
            with suppress(OSError):
                stamp = self._stamp(path)
            stamps.append(stamp)
        signature = (str(exe), *stamps)
        if signature != self._installation_stamp:
            version = _read_version_from_root(exe.parent, exe)
            self._installation_key = json.dumps([version, *signature])
            self._installation_stamp = signature
        assert self._installation_key is not None
        return self._installation_key

    def _effective_cache_dir(self) -> Path:
        return self._cache_dir if self._cache_dir is not None else docs_cache_dir(ensure=True)

    def _index_cache_path(self) -> Path:
        return self._effective_cache_dir() / "api_index.json"

    def _load_or_build_index(self, *, refresh: bool = False) -> dict[str, Any]:
        cache_path = self._index_cache_path()
        install_key: str | None = None
        with suppress(JlcedaCliError, OSError):
            install_key = self._installed_version_key()
        if not refresh:
            cached = self._read_cache(cache_path)
            cached_install_key = cached.get("installation_key")
            if isinstance(cached.get("types"), list) and (
                install_key is None
                or cached_install_key is None
                or cached_install_key == install_key
            ):
                return cached

        api_env = self._client.doc_api()
        api_val = api_env.get("value") if isinstance(api_env, dict) else {}
        types_list = api_val.get("types", []) if isinstance(api_val, dict) else []

        format_types: list[dict[str, Any]] = []
        with suppress(JlcedaCliError):
            fmt_env = self._client.doc_format()
            fmt_val = fmt_env.get("value") if isinstance(fmt_env, dict) else {}
            if isinstance(fmt_val, dict) and isinstance(fmt_val.get("types"), list):
                format_types = fmt_val["types"]

        payload = {
            "source": "lceda-pro doc api",
            "installation_key": install_key,
            "types": types_list,
            "format_types": format_types,
            "type_count": len(types_list),
            "format_type_count": len(format_types),
        }
        self._write_cache(cache_path, payload)
        return payload

    def status(self, *, refresh: bool = False) -> dict[str, Any]:
        try:
            idx = self._load_or_build_index(refresh=refresh)
            return {
                "available": True,
                "source": "lceda-pro doc api",
                "type_count": idx.get("type_count", len(idx.get("types", []))),
                "format_type_count": idx.get("format_type_count", len(idx.get("format_types", []))),
                "cache_path": str(self._index_cache_path()),
            }
        except JlcedaCliError as exc:
            return {
                "available": False,
                "source": "lceda-pro doc api",
                "error": str(exc),
                "error_code": exc.code,
            }

    def query(self, query_text: str, *, limit: int = 12) -> dict[str, Any]:
        q = str(query_text or "").strip()
        if not q:
            return {"query": q, "hits": [], "total": 0}
        idx = self._load_or_build_index()
        tokens = [t.lower() for t in re.split(r"[\s./:]+", q) if t]
        scored: list[tuple[int, dict[str, Any]]] = []
        for namespace, entries in (
            ("api", idx.get("types") or []),
            ("format", idx.get("format_types") or []),
        ):
            for entry in entries:
                if not isinstance(entry, dict):
                    continue
                name = str(entry.get("name") or "")
                comment = str(entry.get("comment") or "")
                hay = f"{name} {comment}".lower()
                if not all(tok in hay for tok in tokens):
                    continue
                score = 0
                lname = name.lower()
                if lname == q.lower():
                    score += 100
                elif q.lower() in lname:
                    score += 50
                for tok in tokens:
                    if tok in lname:
                        score += 15
                    elif tok in comment.lower():
                        score += 5
                if namespace == "api":
                    score += 3
                scored.append(
                    (
                        score,
                        {
                            "id": f"{namespace}:{name}",
                            "namespace": namespace,
                            "name": name,
                            "comment": comment,
                            "visibility": entry.get("visibility", "public"),
                        },
                    )
                )
        scored.sort(key=lambda pair: (-pair[0], pair[1]["name"]))
        hits = [item for _, item in scored[: max(1, int(limit))]]
        # If local type index returned nothing, ask lceda-pro doc api --search directly.
        if not hits:
            with suppress(JlcedaCliError):
                env = self._client.doc_api(search=q)
                val = env.get("value")
                if isinstance(val, dict):
                    raw_matches = val.get("matches") or val.get("types") or val.get("results") or []
                    if isinstance(raw_matches, list):
                        for item in raw_matches[: max(1, int(limit))]:
                            if isinstance(item, dict):
                                nm = str(item.get("name") or item.get("className") or "")
                                hits.append(
                                    {
                                        "id": f"api:{nm}",
                                        "namespace": "api",
                                        "name": nm,
                                        "comment": str(
                                            item.get("comment") or item.get("title") or ""
                                        ),
                                        "raw": item,
                                    }
                                )
        return {"query": q, "hits": hits, "total": len(scored) or len(hits)}

    def get(
        self, doc_id_or_symbol: str, *, refresh: bool = False, max_chars: int | None = None
    ) -> dict[str, Any]:
        """Return a detail; a character limit truncates its value as text, not its metadata."""
        if max_chars is not None:
            max_chars = int(max_chars)
            if max_chars < 0:
                raise ValueError("max_chars must be non-negative")
        raw = str(doc_id_or_symbol or "").strip()
        if not raw:
            raise JlcedaCliError("doc_id / symbol is required", code="invalid_param")
        namespace = "api"
        target = raw
        if ":" in raw and raw.split(":", 1)[0] in {"api", "format"}:
            namespace, target = raw.split(":", 1)
        doc_id = f"{namespace}:{target}"
        cache_path = self._effective_cache_dir() / "docs_detail_cache.json"
        version = self._installed_version_key()
        cache = self._read_cache(cache_path)
        if cache.get("installation") != version or not isinstance(cache.get("docs"), dict):
            cache = {"installation": version, "docs": {}}
        doc = cache["docs"].get(doc_id)
        if refresh or not isinstance(doc, dict):
            doc = self._fetch_detail(namespace, target)
            cache["docs"][doc_id] = doc
            self._write_cache(cache_path, cache)
        result = deepcopy(doc)
        if max_chars is not None:
            value = result["value"]
            text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
            if len(text) > max_chars:
                result["value"] = text[:max_chars]
                result["truncated"] = True
        return result

    def _fetch_detail(self, namespace: str, target: str) -> dict[str, Any]:
        if namespace == "format":
            env = self._client.doc_format(type_name=target)
            return {"id": f"format:{target}", "namespace": "format", "value": env.get("value")}

        class_name = target
        method_name: str | None = None
        if "." in target:
            class_name, method_name = target.split(".", 1)
        env = self._client.doc_api(class_name=class_name, method_name=method_name)
        return {
            "id": f"api:{target}",
            "namespace": "api",
            "class_name": class_name,
            "method_name": method_name,
            "value": env.get("value"),
        }

    def symbol(self, symbol_name: str) -> dict[str, Any]:
        try:
            return self.get(symbol_name)
        except JlcedaCliError:
            return self.query(symbol_name, limit=10)
