"""Canonical data, context, ledger, and bundled extension paths for JLCEDA Agent Bridge."""

from __future__ import annotations

import os
from pathlib import Path


def agent_home(*, ensure: bool = False) -> Path:
    raw = (
        os.environ.get("JLCEDA_AGENT_DATA_DIR", "").strip()
        or os.environ.get("JLCEDA_AGENT_HOME", "").strip()
    )
    root = Path(raw).expanduser() if raw else Path.home() / ".jlceda-agent"
    if ensure:
        root.mkdir(parents=True, exist_ok=True)
    return root


def contexts_dir(*, ensure: bool = False) -> Path:
    path = agent_home(ensure=ensure) / "contexts"
    if ensure:
        path.mkdir(parents=True, exist_ok=True)
    return path


def runtime_dir(*, ensure: bool = False) -> Path:
    path = agent_home(ensure=ensure) / "runtime"
    if ensure:
        path.mkdir(parents=True, exist_ok=True)
    return path


def docs_cache_dir(*, ensure: bool = False) -> Path:
    path = runtime_dir(ensure=ensure) / "docs_cache"
    if ensure:
        path.mkdir(parents=True, exist_ok=True)
    return path


def runs_dir(*, ensure: bool = False) -> Path:
    path = agent_home(ensure=ensure) / "runs"
    if ensure:
        path.mkdir(parents=True, exist_ok=True)
    return path


def isolated_runs_dir(*, ensure: bool = False) -> Path:
    path = agent_home(ensure=ensure) / "isolated_runs"
    if ensure:
        path.mkdir(parents=True, exist_ok=True)
    return path


def patches_path(*, ensure: bool = False) -> Path:
    return runtime_dir(ensure=ensure) / "patches.json"


def default_ledger_path(*, ensure: bool = False) -> Path:
    return runtime_dir(ensure=ensure) / "ledger.sqlite3"


def default_jobs_path(*, ensure: bool = False) -> Path:
    return runtime_dir(ensure=ensure) / "jobs.sqlite3"


def repo_root_dir() -> Path:
    return Path(__file__).resolve().parents[2]


def extension_dir() -> Path:
    return repo_root_dir() / "extension"


def find_built_eext() -> Path | None:
    build_dir = extension_dir() / "build"
    if not build_dir.is_dir():
        return None
    matches = sorted(build_dir.glob("*.eext"), key=lambda p: p.stat().st_mtime, reverse=True)
    return matches[0] if matches else None
