"""Command-line entrypoint for ``jlceda-agent``."""

from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Sequence
from pathlib import Path
from typing import Any

from . import __version__
from .cli_client import JlcedaCliClient
from .context_store import get_context_refs, list_context_refs
from .discovery import discover_jlceda_installations
from .docs_backend import JlcedaDocsBackend
from .doctor import run_doctor
from .extension_manager import extension_status, install_extension, uninstall_extension
from .paths import default_jobs_path, default_ledger_path, extension_dir, find_built_eext
from .runtime_server import run_worker, serve


def _emit(payload: Any, *, pretty: bool) -> None:
    if pretty:
        print(json.dumps(payload, ensure_ascii=False, indent=2))
    else:
        print(json.dumps(payload, ensure_ascii=False))


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="jlceda-agent",
        description="JLCEDA Pro / EasyEDA Pro Protocol v2 Bridge & Copy-for-AI CLI.",
    )
    parser.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    parser.add_argument("--pretty", action="store_true", help="Pretty-print JSON output.")

    sub = parser.add_subparsers(dest="command", required=True)

    codex = sub.add_parser("codex", help="Serve Codex MCP and the JLCEDA copy endpoint.")
    codex.add_argument("--show-path", action="store_true", help="Print the pairing file path.")
    codex.add_argument(
        "--sidecar", action="store_true", help="Run only the copy endpoint for existing MCP users."
    )

    # doctor
    doc_cmd = sub.add_parser("doctor", help="Inspect JLCEDA Pro installs, sessions, and extension.")
    doc_cmd.add_argument("--no-probe", action="store_true", help="Skip spawning lceda-pro doctor.")

    # discover
    sub.add_parser("discover", help="Discover local JLCEDA Pro / EasyEDA Pro installations.")

    # sessions
    sess_cmd = sub.add_parser("sessions", help="List open JLCEDA Pro CLI sessions.")
    sess_sub = sess_cmd.add_subparsers(dest="sessions_cmd", required=True)
    sess_sub.add_parser("list")

    # docs
    docs_cmd = sub.add_parser("docs", help="Query local JLCEDA Pro API & format docs.")
    docs_sub = docs_cmd.add_subparsers(dest="docs_cmd", required=True)
    ds = docs_sub.add_parser("status")
    ds.add_argument("--refresh", action="store_true")
    dq = docs_sub.add_parser("query")
    dq.add_argument("query")
    dq.add_argument("--limit", type=int, default=12)
    dg = docs_sub.add_parser("get")
    dg.add_argument("symbol")

    # context
    ctx_cmd = sub.add_parser("context", help="List or fetch stored eda.context-ref/v1 captures.")
    ctx_sub = ctx_cmd.add_subparsers(dest="context_cmd", required=True)
    cl = ctx_sub.add_parser("list")
    cl.add_argument("--limit", type=int, default=20)
    cg = ctx_sub.add_parser("get")
    cg.add_argument("refs", nargs="+")

    # extension
    ext_cmd = sub.add_parser(
        "extension", help="Inspect, install, or uninstall the Copy-for-AI .eext extension."
    )
    ext_sub = ext_cmd.add_subparsers(dest="extension_cmd", required=True)
    ext_sub.add_parser("info")
    ext_install = ext_sub.add_parser(
        "install",
        help="Install or upgrade the .eext package inside JLCEDA Pro automatically (zero clicks).",
    )
    ext_install.add_argument("--eext", type=Path, default=None, help="Path to a .eext package.")
    ext_install.add_argument(
        "--session", default=None, help="Existing JLCEDA session ID to hot-reload."
    )
    ext_install.add_argument("--disable", action="store_true", help="Install in disabled state.")
    ext_install.add_argument(
        "--no-external",
        action="store_true",
        help="Do not enable external interaction permission after install.",
    )
    ext_install.add_argument(
        "--no-header-menu",
        action="store_true",
        help="Do not pin extension menu on the header bar.",
    )
    ext_status = ext_sub.add_parser(
        "status", help="Check whether Copy-for-AI is installed and loaded in JLCEDA Pro."
    )
    ext_status.add_argument("--uuid", default=None)
    ext_status.add_argument("--session", default=None)
    ext_uninstall = ext_sub.add_parser("uninstall", help="Uninstall Copy-for-AI from JLCEDA Pro.")
    ext_uninstall.add_argument("--uuid", default=None)
    ext_uninstall.add_argument("--session", default=None)

    # runtime serve | worker
    rt_cmd = sub.add_parser("runtime", help="Protocol v2 stdio server and worker.")
    rt_sub = rt_cmd.add_subparsers(dest="runtime_cmd", required=True)
    rt_serve = rt_sub.add_parser("serve", help="Run Protocol v2 JSON-lines server on stdin/stdout.")
    rt_serve.add_argument("--ledger", type=Path, default=None)
    rt_serve.add_argument("--jobs", type=Path, default=None)
    rt_serve.add_argument("--contexts", type=Path, default=None)

    rt_worker = rt_sub.add_parser("worker", help="Execute one detached Protocol v2 job.")
    rt_worker.add_argument("--jobs", type=Path, required=True)
    rt_worker.add_argument("--ledger", type=Path, required=True)
    rt_worker.add_argument("--job-id", required=True)

    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(list(argv) if argv is not None else None)
    pretty = bool(args.pretty)

    if args.command == "codex":
        from .codex import serve as serve_codex
        from .codex import state_file

        if args.show_path:
            print(state_file())
        else:
            serve_codex(sidecar=args.sidecar)
        return 0

    if args.command == "doctor":
        _emit(run_doctor(probe_cli=not args.no_probe), pretty=pretty)
        return 0

    if args.command == "discover":
        _emit(
            {"installations": [i.to_dict() for i in discover_jlceda_installations()]}, pretty=pretty
        )
        return 0

    if args.command == "sessions":
        client = JlcedaCliClient()
        _emit({"sessions": client.list_sessions()}, pretty=pretty)
        return 0

    if args.command == "docs":
        backend = JlcedaDocsBackend()
        if args.docs_cmd == "status":
            _emit(backend.status(refresh=bool(args.refresh)), pretty=pretty)
            return 0
        if args.docs_cmd == "query":
            _emit(backend.query(args.query, limit=args.limit), pretty=pretty)
            return 0
        if args.docs_cmd == "get":
            _emit(backend.get(args.symbol), pretty=pretty)
            return 0

    if args.command == "context":
        if args.context_cmd == "list":
            _emit({"contexts": list_context_refs(limit=args.limit)}, pretty=pretty)
            return 0
        if args.context_cmd == "get":
            found, missing = get_context_refs(args.refs)
            _emit({"contexts": found, "missing": missing}, pretty=pretty)
            return 0

    if args.command == "extension":
        if args.extension_cmd == "info":
            eext = find_built_eext()
            _emit(
                {
                    "extension_dir": str(extension_dir()),
                    "built_eext": str(eext) if eext else None,
                    "install_command": "jlceda-agent extension install",
                    "install_hint": (
                        "Run `jlceda-agent extension install` to install/upgrade automatically via "
                        "JLCEDA Pro CLI (zero clicks), or manually import built_eext in "
                        "高级 -> 扩展管理器 -> 导入本地扩展."
                    ),
                },
                pretty=pretty,
            )
            return 0
        if args.extension_cmd == "install":
            res = install_extension(
                args.eext,
                enable=not bool(args.disable),
                allow_external=not bool(args.no_external),
                show_header_menu=not bool(args.no_header_menu),
                session_id=args.session,
            )
            _emit(res, pretty=pretty)
            return 0 if res.get("ok") else 1
        if args.extension_cmd == "status":
            res = extension_status(uuid=args.uuid, session_id=args.session)
            _emit(res, pretty=pretty)
            return 0 if res.get("ok") else 1
        if args.extension_cmd == "uninstall":
            res = uninstall_extension(uuid=args.uuid, session_id=args.session)
            _emit(res, pretty=pretty)
            return 0 if res.get("ok") else 1

    if args.command == "runtime":
        if args.runtime_cmd == "serve":
            ledger = args.ledger if args.ledger is not None else default_ledger_path(ensure=True)
            jobs = args.jobs if args.jobs is not None else default_jobs_path(ensure=True)
            serve(ledger, sys.stdin, sys.stdout, jobs_path=jobs, contexts_path=args.contexts)
            return 0
        if args.runtime_cmd == "worker":
            resp = run_worker(args.jobs, args.ledger, args.job_id)
            _emit(resp.to_dict(), pretty=pretty)
            return 0

    parser.print_help()
    return 2
