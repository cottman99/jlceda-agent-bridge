"""Environment and installation diagnostics for JLCEDA Agent Bridge."""

from __future__ import annotations

from contextlib import suppress
from typing import Any

from . import __version__
from .cli_client import JlcedaCliClient, JlcedaCliError
from .context_store import list_context_refs
from .discovery import discover_jlceda_installations
from .paths import agent_home, contexts_dir, extension_dir, find_built_eext


def run_doctor(*, probe_cli: bool = True) -> dict[str, Any]:
    installs = discover_jlceda_installations()
    eext = find_built_eext()
    recent = list_context_refs(limit=5)
    report: dict[str, Any] = {
        "ok": bool(installs),
        "bridge": "jlceda-agent-bridge",
        "version": __version__,
        "agent_home": str(agent_home()),
        "contexts_dir": str(contexts_dir()),
        "recent_contexts_count": len(recent),
        "installations": [i.to_dict() for i in installs],
        "extension_dir": str(extension_dir()),
        "built_eext": str(eext) if eext else None,
        "cli_doctor": None,
        "sessions": [],
    }
    if probe_cli and installs:
        client = JlcedaCliClient(executable=installs[0].executable)
        with suppress(JlcedaCliError):
            report["cli_doctor"] = client.doctor(timeout=10.0)
        with suppress(JlcedaCliError):
            report["sessions"] = client.list_sessions(timeout=10.0)
    return report
