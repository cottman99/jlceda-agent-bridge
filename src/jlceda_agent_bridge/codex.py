"""Run Codex's MCP session and the JLCEDA clipboard endpoint over the same store."""

from __future__ import annotations

import hashlib
import os
import sys
import tempfile
import threading
from contextlib import contextmanager
from pathlib import Path


def state_file() -> Path:
    from eda_bridge_runtime.resources import runtime_home

    home = runtime_home().resolve()
    if os.name == "nt":
        # Pro 4.1.126 can read the user's temp tree but not arbitrary profile files.
        # Separate endpoints for independent Runtime homes, leaving the DB in place.
        key = hashlib.sha256(os.path.normcase(str(home)).encode()).hexdigest()[:16]
        return Path(tempfile.gettempdir()).resolve() / f"jlceda-{key}" / "jlceda-codex.json"
    return home / "jlceda-codex.json"


@contextmanager
def _owner(path: Path):
    """Only one desktop process publishes a connection. Closing releases the OS lock."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.with_suffix(".lock").open("a+b") as lock:
        try:
            if os.name == "nt":
                import msvcrt

                lock.seek(0)
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl

                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except (BlockingIOError, PermissionError):
            yield False
            return
        yield True


def _listen(control, stop: threading.Event, ready: threading.Event) -> None:
    from eda_bridge_runtime.local_api import LocalAPIServer

    path = state_file()
    while not stop.is_set():
        with _owner(path) as acquired:
            if acquired:
                api = LocalAPIServer(control, port=0, state_path=path)
                try:
                    api.start()
                    ready.set()
                    stop.wait()
                finally:
                    api.stop()
                return
        ready.set()
        stop.wait(1)


def serve(*, sidecar: bool = False) -> None:
    from eda_bridge_runtime.control_plane import ControlPlane
    from eda_bridge_runtime.mcp import serve_mcp_stdio

    for stream in (sys.stdin, sys.stdout):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="strict")
    control = ControlPlane()
    stop, ready = threading.Event(), threading.Event()
    listener = threading.Thread(target=_listen, args=(control, stop, ready), daemon=True)
    try:
        listener.start()
        if not ready.wait(5) or not listener.is_alive():
            raise RuntimeError("Cannot start the copy endpoint. Check the runtime directory.")
        if sidecar:
            print(f"JLCEDA pairing file: {state_file()}", flush=True)
            try:
                while listener.is_alive():
                    listener.join(timeout=1)
            except KeyboardInterrupt:
                pass
        else:
            serve_mcp_stdio(control=control)
    finally:
        stop.set()
        listener.join(timeout=3)
        control.close()
