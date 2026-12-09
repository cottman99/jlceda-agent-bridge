"""Local documentation backend powered by ``lceda-pro doc api`` and ``doc format``."""

from __future__ import annotations

import json
import re
from contextlib import suppress
from pathlib import Path
from typing import Any

from .cli_client import JlcedaCliClient, JlcedaCliError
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

    def _effective_cache_dir(self) -> Path:
        return self._cache_dir if self._cache_dir is not None else docs_cache_dir(ensure=True)

    def _index_cache_path(self) -> Path:
        return self._effective_cache_dir() / "api_index.json"

    def _load_or_build_index(self, *, refresh: bool = False) -> dict[str, Any]:
        cache_path = self._index_cache_path()
        if not refresh and cache_path.is_file():
            with suppress(OSError, ValueError):
                cached = json.loads(cache_path.read_text(encoding="utf-8"))
                if isinstance(cached, dict) and isinstance(cached.get("types"), list):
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
            "types": types_list,
            "format_types": format_types,
            "type_count": len(types_list),
            "format_type_count": len(format_types),
        }
        with suppress(OSError):
            cache_path.parent.mkdir(parents=True, exist_ok=True)
            cache_path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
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

    def get(self, doc_id_or_symbol: str) -> dict[str, Any]:
        raw = str(doc_id_or_symbol or "").strip()
        if not raw:
            raise JlcedaCliError("doc_id / symbol is required", code="invalid_param")
        namespace = "api"
        target = raw
        if ":" in raw and raw.split(":", 1)[0] in {"api", "format"}:
            namespace, target = raw.split(":", 1)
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
