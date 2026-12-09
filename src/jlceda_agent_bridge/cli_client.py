"""Subprocess client wrapping the official ``lceda-pro`` built-in CLI."""

from __future__ import annotations

import json
import os
import subprocess
import tempfile
from collections.abc import Mapping, Sequence
from contextlib import suppress
from pathlib import Path
from typing import Any

from eda_bridge_runtime.kernel import ExecutionError, check_cancellation, run_owned_process

from .discovery import resolve_jlceda_executable


class JlcedaCliError(RuntimeError):
    """Structured error raised when invoking ``lceda-pro`` fails."""

    def __init__(
        self,
        message: str,
        *,
        code: str = "cli_error",
        details: Mapping[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.details = dict(details or {})


def _parse_json_envelope(raw_stdout: str, raw_stderr: str, returncode: int) -> dict[str, Any]:
    text = (raw_stdout or "").strip()
    if not text and raw_stderr:
        text = raw_stderr.strip()
    # lceda-pro emits one JSON envelope (possibly preceded by blank lines or warnings).
    for candidate in (
        text,
        *(line.strip() for line in reversed(text.splitlines()) if line.strip()),
    ):
        if candidate.startswith("{") and candidate.endswith("}"):
            with suppress(json.JSONDecodeError):
                parsed = json.loads(candidate)
                if isinstance(parsed, dict):
                    return parsed
    # Try finding first '{' to last '}' in stdout.
    start = text.find("{")
    end = text.rfind("}")
    if start != -1 and end > start:
        with suppress(json.JSONDecodeError):
            parsed = json.loads(text[start : end + 1])
            if isinstance(parsed, dict):
                return parsed
    raise JlcedaCliError(
        f"lceda-pro returned non-JSON output (exit={returncode}): {(text or raw_stderr)[:400]}",
        code="invalid_json",
        details={"returncode": returncode, "stdout": raw_stdout[:800], "stderr": raw_stderr[:800]},
    )


class JlcedaCliClient:
    """CLI wrapper with owned process-tree cleanup and cooperative cancellation."""

    def __init__(
        self,
        executable: str | Path | None = None,
        *,
        default_timeout: float = 60.0,
    ) -> None:
        self._explicit_exe = Path(executable).expanduser() if executable else None
        self.default_timeout = float(default_timeout)

    def executable(self) -> Path:
        exe = resolve_jlceda_executable(self._explicit_exe)
        if exe is None:
            raise JlcedaCliError(
                "JLCEDA Pro / EasyEDA Pro executable (lceda-pro) not found. "
                "Set JLCEDA_PRO_EXE or JLCEDA_PRO_ROOT.",
                code="executable_not_found",
            )
        return exe

    def run_json(
        self,
        args: Sequence[str],
        *,
        timeout: float | None = None,
        check_ok: bool = True,
    ) -> dict[str, Any]:
        exe = self.executable()
        cmd = [str(exe), *[str(a) for a in args]]
        eff_timeout = float(timeout if timeout is not None else self.default_timeout)
        env = dict(os.environ)
        env.setdefault("PYTHONIOENCODING", "utf-8")
        check_cancellation()
        try:
            proc = run_owned_process(
                cmd,
                timeout=eff_timeout,
                kill_tree=True,
                env=env,
            )
        except ExecutionError as exc:
            # The kernel polls cancellation and stops the owned CLI tree. Preserve
            # cancellation facts; only translate its deadline error to our CLI API.
            if exc.code == "timed_out" or (
                exc.code == "execution_uncertain"
                and str(exc).startswith("Execution deadline elapsed;")
            ):
                raise JlcedaCliError(
                    f"lceda-pro command timed out after {eff_timeout:.1f}s: {' '.join(args[:4])}",
                    code="timeout",
                    details={"args": list(args), **exc.to_dict()},
                ) from exc
            raise
        except subprocess.TimeoutExpired as exc:
            raise JlcedaCliError(
                f"lceda-pro command timed out after {eff_timeout:.1f}s: {' '.join(args[:4])}",
                code="timeout",
                details={"args": list(args)},
            ) from exc
        except OSError as exc:
            raise JlcedaCliError(
                f"Failed to launch {exe}: {exc}",
                code="spawn_failed",
                details={"executable": str(exe)},
            ) from exc

        envelope = _parse_json_envelope(proc.stdout, proc.stderr, proc.returncode)
        if check_ok and not envelope.get("ok"):
            err = envelope.get("error") or {}
            err_code = str(err.get("code") or "cli_failed")
            err_msg = str(err.get("message") or f"lceda-pro failed ({err_code})")
            raise JlcedaCliError(err_msg, code=err_code, details=envelope)
        return envelope

    def doctor(self, *, timeout: float = 15.0) -> dict[str, Any]:
        return self.run_json(["doctor"], timeout=timeout, check_ok=False)

    def list_sessions(self, *, timeout: float = 15.0) -> list[dict[str, Any]]:
        env = self.run_json(["session", "list"], timeout=timeout, check_ok=True)
        val = env.get("value")
        return list(val) if isinstance(val, list) else []

    def open_session(
        self,
        *,
        path: str | Path | None = None,
        headless: bool = True,
        timeout: float = 60.0,
    ) -> dict[str, Any]:
        args = ["open"]
        if path:
            args.extend(["--path", str(path)])
        if headless:
            args.append("--headless")
        env = self.run_json(args, timeout=timeout, check_ok=True)
        val = env.get("value")
        return dict(val) if isinstance(val, dict) else {}

    def close_session(
        self,
        session_id: str,
        *,
        destroy: bool = True,
        timeout: float = 30.0,
    ) -> dict[str, Any]:
        args = ["session", "close", "--session", str(session_id)]
        if destroy:
            args.append("--destroy")
        env = self.run_json(args, timeout=timeout, check_ok=False)
        val = env.get("value")
        return dict(val) if isinstance(val, dict) else env

    def invoke(
        self,
        session_id: str,
        code: str,
        *,
        args: Mapping[str, Any] | None = None,
        ext_uuid: str | None = None,
        timeout: float | None = None,
    ) -> dict[str, Any]:
        eff_timeout = float(timeout if timeout is not None else self.default_timeout)
        tmp_path: Path | None = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="w",
                suffix=".js",
                prefix="jlceda_invoke_",
                encoding="utf-8",
                delete=False,
            ) as fh:
                fh.write(code)
                tmp_path = Path(fh.name)
            cli_args = [
                "invoke",
                "--session",
                str(session_id),
                "--code-file",
                str(tmp_path),
                "--timeout",
                str(max(1000, int(eff_timeout * 1000))),
            ]
            if args is not None:
                cli_args.extend(["--args", json.dumps(dict(args), ensure_ascii=False)])
            if ext_uuid:
                cli_args.extend(["--ext-uuid", str(ext_uuid)])
            return self.run_json(cli_args, timeout=eff_timeout + 10.0, check_ok=True)
        finally:
            if tmp_path is not None:
                with suppress(OSError):
                    tmp_path.unlink()

    def doc_api(
        self,
        *,
        class_name: str | None = None,
        method_name: str | None = None,
        search: str | None = None,
        timeout: float = 30.0,
    ) -> dict[str, Any]:
        cli_args = ["doc", "api"]
        if class_name:
            cli_args.extend(["--class-name", class_name])
        if method_name:
            cli_args.extend(["--method-name", method_name])
        if search:
            cli_args.extend(["--search", search])
        return self.run_json(cli_args, timeout=timeout, check_ok=True)

    def doc_format(
        self,
        *,
        type_name: str | None = None,
        search: str | None = None,
        timeout: float = 30.0,
    ) -> dict[str, Any]:
        cli_args = ["doc", "format"]
        if type_name:
            cli_args.extend(["--type-name", type_name])
        if search:
            cli_args.extend(["--search", search])
        return self.run_json(cli_args, timeout=timeout, check_ok=True)
