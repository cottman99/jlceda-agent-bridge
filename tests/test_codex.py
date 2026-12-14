"""JLCEDA and Codex share a rotating endpoint but keep independent MCP sessions."""

import json
import os
import tempfile
import threading
import urllib.request
from pathlib import Path

from eda_bridge_runtime import mcp

from jlceda_agent_bridge import codex


def test_pairing_lifecycle(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("EDA_RUNTIME_HOME", str(tmp_path))
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path / "temp"))
    state = codex.state_file()
    assert state.name == "jlceda-codex.json"
    if os.name == "nt":
        assert state.parent.parent == (tmp_path / "temp").resolve()
        monkeypatch.setenv("EDA_RUNTIME_HOME", str(tmp_path / "other"))
        assert state != codex.state_file()
        monkeypatch.setenv("EDA_RUNTIME_HOME", str(tmp_path))
    seen = []

    def serve_mcp_stdio(*, control):
        info = json.loads(state.read_text(encoding="utf8"))
        assert info["host"] == "127.0.0.1"
        url = info["api_url"] + "/v1/contexts?limit=1"
        req = urllib.request.Request(url, headers={"Authorization": "Bearer " + info["token"]})
        with urllib.request.urlopen(req, timeout=5) as result:
            assert result.status == 200
        seen.append(info["token"])
        stop, ready = threading.Event(), threading.Event()
        other = threading.Thread(target=codex._listen, args=(control, stop, ready), daemon=True)
        other.start()
        try:
            assert ready.wait(5)
            assert json.loads(state.read_text(encoding="utf8")) == info
        finally:
            stop.set()
            other.join(timeout=3)
        assert state.is_file()

    monkeypatch.setattr(mcp, "serve_mcp_stdio", serve_mcp_stdio)
    for _ in range(2):
        codex.serve()
        assert not state.exists()
    assert seen[0] != seen[1]
