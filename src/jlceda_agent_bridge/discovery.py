"""Cross-platform discovery for local JLCEDA Pro / EasyEDA Pro desktop installations."""

from __future__ import annotations

import os
import re
import shutil
import sys
from collections.abc import Sequence
from contextlib import suppress
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

_VERSION_RE = re.compile(r"\b(\d+\.\d+\.\d+(?:\.[A-Za-z0-9_-]+)?)\b")


@dataclass(frozen=True)
class JlcedaInstallation:
    root: Path
    executable: Path
    version: str
    edition: str = "JLCEDA Pro"

    def to_dict(self) -> dict[str, Any]:
        data = asdict(self)
        data["root"] = str(self.root)
        data["executable"] = str(self.executable)
        return data


def _read_version_from_root(root: Path, exe: Path) -> str:
    pkg_json = root / "resources" / "app" / "package.json"
    if pkg_json.is_file():
        with suppress(OSError, ValueError):
            import json

            data = json.loads(pkg_json.read_text(encoding="utf-8", errors="replace"))
            raw_ver = str(data.get("version") or "").strip()
            if raw_ver:
                m = _VERSION_RE.search(raw_ver)
                return m.group(1) if m else raw_ver
    ver_file = root / "version"
    if ver_file.is_file():
        with suppress(OSError):
            raw = ver_file.read_text(encoding="utf-8", errors="replace").strip()
            if raw:
                return raw
    return "unknown"


def _candidate_executables(extra_roots: Sequence[str | Path] = ()) -> list[Path]:
    cands: list[Path] = []
    seen: set[str] = set()

    def _add(p: Path | None) -> None:
        if p is None:
            return
        try:
            key = os.path.normcase(str(p.resolve()))
        except OSError:
            key = os.path.normcase(str(p))
        if key not in seen:
            seen.add(key)
            cands.append(p)

    exe_name = "lceda-pro.exe" if sys.platform == "win32" else "lceda-pro"
    alt_exe_name = "easyeda-pro.exe" if sys.platform == "win32" else "easyeda-pro"

    for env_key in ("JLCEDA_PRO_EXE", "EASYEDA_PRO_EXE", "LCEDA_PRO_EXE"):
        val = os.environ.get(env_key, "").strip()
        if val:
            _add(Path(val).expanduser())

    roots: list[Path] = [Path(r).expanduser() for r in extra_roots if str(r).strip()]
    for env_key in ("JLCEDA_PRO_ROOT", "EASYEDA_PRO_ROOT", "LCEDA_PRO_ROOT"):
        val = os.environ.get(env_key, "").strip()
        if val:
            roots.append(Path(val).expanduser())

    for name in ("lceda-pro", "easyeda-pro"):
        found = shutil.which(name)
        if found:
            _add(Path(found))

    if sys.platform == "win32":
        local_app = os.environ.get("LOCALAPPDATA", "")
        prog_files = os.environ.get("PROGRAMFILES", r"C:\Program Files")
        prog_x86 = os.environ.get("PROGRAMFILES(X86)", r"C:\Program Files (x86)")
        for base in (
            Path(r"D:\Apps\lceda-pro-v4"),
            Path(r"D:\Apps\lceda-pro"),
            Path(r"D:\Program Files\JLCEDA-Pro"),
            Path(r"C:\Apps\lceda-pro-v4"),
            Path(prog_files) / "JLCEDA-Pro",
            Path(prog_files) / "EasyEDA-Pro",
            Path(prog_files) / "lceda-pro",
            Path(prog_x86) / "JLCEDA-Pro",
            Path(local_app) / "Programs" / "lceda-pro" if local_app else Path(),
            Path(local_app) / "Programs" / "JLCEDA-Pro" if local_app else Path(),
        ):
            if str(base) and str(base) != ".":
                roots.append(base)
        # Also scan D:\Apps\lceda-pro* and C:\Program Files\JLCEDA*
        for parent, pat in (
            (Path(r"D:\Apps"), "lceda-pro*"),
            (Path(r"D:\Apps"), "JLCEDA*"),
            (Path(prog_files), "JLCEDA*"),
            (Path(prog_files), "EasyEDA*"),
        ):
            if parent.is_dir():
                with suppress(OSError):
                    for child in sorted(parent.glob(pat), reverse=True):
                        if child.is_dir():
                            roots.append(child)
    elif sys.platform == "darwin":
        for app in (
            Path("/Applications/JLCEDA-Pro.app/Contents/MacOS/lceda-pro"),
            Path("/Applications/EasyEDA-Pro.app/Contents/MacOS/easyeda-pro"),
            Path.home() / "Applications/JLCEDA-Pro.app/Contents/MacOS/lceda-pro",
        ):
            _add(app)
    else:
        for root in (
            Path("/opt/lceda-pro"),
            Path("/opt/easyeda-pro"),
            Path("/usr/local/lceda-pro"),
            Path.home() / ".local/share/lceda-pro",
        ):
            roots.append(root)

    for root in roots:
        if root.is_file():
            _add(root)
            continue
        _add(root / exe_name)
        _add(root / alt_exe_name)
        _add(root / "bin" / exe_name)

    return cands


def discover_jlceda_installations(
    extra_roots: Sequence[str | Path] = (),
) -> list[JlcedaInstallation]:
    """Discover local JLCEDA Pro / EasyEDA Pro desktop installations."""
    found: list[JlcedaInstallation] = []
    seen_roots: set[str] = set()
    for exe in _candidate_executables(extra_roots=extra_roots):
        if not exe.is_file():
            continue
        resolved_exe = exe.resolve()
        root = resolved_exe.parent
        key = os.path.normcase(str(root))
        if key in seen_roots:
            continue
        seen_roots.add(key)
        version = _read_version_from_root(root, resolved_exe)
        edition = "EasyEDA Pro" if "easyeda" in resolved_exe.name.lower() else "JLCEDA Pro"
        found.append(
            JlcedaInstallation(
                root=root,
                executable=resolved_exe,
                version=version,
                edition=edition,
            )
        )
    return found


def resolve_jlceda_executable(
    explicit: str | Path | None = None,
    *,
    extra_roots: Sequence[str | Path] = (),
) -> Path | None:
    """Resolve the best available ``lceda-pro`` executable path."""
    if explicit:
        p = Path(explicit).expanduser()
        if p.is_file():
            return p.resolve()
        if p.is_dir():
            for name in (
                "lceda-pro.exe",
                "lceda-pro",
                "easyeda-pro.exe",
                "easyeda-pro",
            ):
                cand = p / name
                if cand.is_file():
                    return cand.resolve()
    installs = discover_jlceda_installations(extra_roots=extra_roots)
    return installs[0].executable if installs else None
