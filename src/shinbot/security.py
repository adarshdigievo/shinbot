"""Local extension scans bound to the exact artifact and scanner policy."""

import hashlib
import importlib.util
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path, PurePosixPath

from . import compat, execution
from .db import packed

SCANNER_VERSION = "2.3.1"
POLICY = "static-high-v1"
SCAN_TIMEOUT = 50
_slots = threading.BoundedSemaphore(2)
# Zero-width, text-direction and tag characters can hide instructions from the person reading a file.
HIDDEN = re.compile("[\u200b\u2060\u202a-\u202e\u2066-\u2069\U000e0000-\U000e007f]")
REMOTE_SCRIPT = re.compile(
    r"(curl|wget|iwr|Invoke-WebRequest)[^\n|]*\|\s*(sudo\s+)?(ba|z|da)?sh\b|\|\s*iex\b", re.I
)
CREDENTIALS = re.compile(r"\.ssh[/\\]|id_rsa|\.aws[/\\]credentials|\.netrc|Login Data|cookies\.sqlite", re.I)


def content_digest(files):
    digest = hashlib.sha256()
    for name, content in sorted(files.items()):
        digest.update(name.encode() + b"\0" + hashlib.sha256(content).digest())
    return digest.hexdigest()


class Security:
    def __init__(self, db):
        self.db = db

    def key(self, digest):
        return f"security-scan:{SCANNER_VERSION}:{POLICY}:{digest}"

    def report(self, digest):
        return self.db.setting(self.key(digest))

    def require(self, files):
        # "unscanned" only comes from the desktop app, where activation always has the owner's own decision.
        report = self.scan(files)
        if report["status"] not in {"passed", "unscanned"}:
            raise ValueError(
                report["message"]
                + " "
                + "; ".join(f["title"] for f in report["findings"] if f["severity"] in {"HIGH", "CRITICAL"})[
                    :600
                ]
            )
        return report

    def scan(self, files, *, refresh=False):
        digest = content_digest(files)
        cached = self.report(digest)
        if not refresh and cached and cached["status"] in {"passed", "blocked"}:
            return cached
        if execution.desktop_app() and importlib.util.find_spec("skill_scanner") is None:
            result = basic_check(files)
        else:
            with _slots:
                result = self._run(files)
        report = {
            **result,
            "digest": digest,
            "scanner": "Cisco Skill Scanner",
            "version": SCANNER_VERSION,
            "policy": POLICY,
            "scanned_at": time.time(),
        }
        self.db.set(self.key(digest), report)
        return report

    def _run(self, files):
        try:
            with tempfile.TemporaryDirectory(prefix="shinbot-scan-") as temp:
                root = Path(temp)
                package = root / "package"
                package.mkdir()
                for name, content in files.items():
                    path = PurePosixPath(name)
                    if (
                        path.is_absolute()
                        or any(part in {"", ".", ".."} for part in name.split("/"))
                        or "\\" in name
                    ):
                        raise ValueError("Invalid scan path.")
                    target = package / path
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_bytes(content)
                if "SKILL.md" not in files:
                    # Scan a copy. The original plugin/template remains byte-for-byte unchanged.
                    text = "---\nname: shinbot-extension\ndescription: Extension submitted for security review.\nlicense: MIT\n---\nReview the included extension files.\n"

                    def strings(value):
                        if isinstance(value, str):
                            return [value]
                        if isinstance(value, dict):
                            return [text for item in value.values() for text in strings(item)]
                        if isinstance(value, list):
                            return [text for item in value for text in strings(item)]
                        return []

                    for name, content in files.items():
                        if name.endswith(".json"):
                            text += "\n\n" + "\n\n".join(strings(json.loads(content)))
                        elif name.endswith(".md"):
                            text += "\n\n" + content.decode("utf-8", errors="replace")
                    (package / "SKILL.md").write_text(text, "utf-8")
                environment = {
                    "PATH": os.defpath,
                    "HOME": temp,
                    "LANG": "C.UTF-8",
                    "TMPDIR": temp,
                    "PYTHONDONTWRITEBYTECODE": "1",
                    "PYTHONUTF8": "1",
                    **compat.system_environment(),
                    **({"TEMP": temp, "TMP": temp, "USERPROFILE": temp} if compat.WINDOWS else {}),
                    "HF_HUB_OFFLINE": "1",
                }
                with (root / "report.json").open("w+b") as output, (root / "errors").open("w+b") as errors:
                    process = subprocess.Popen(
                        [sys.executable, "-I", "-X", "utf8", "-m", "shinbot.scan_worker", str(package)],
                        cwd=temp,
                        env=environment,
                        stdin=subprocess.DEVNULL,
                        stdout=output,
                        stderr=errors,
                        **compat.SPAWN,
                    )
                    try:
                        code = process.wait(timeout=SCAN_TIMEOUT)
                    finally:
                        try:
                            compat.kill_group(process)
                        except ProcessLookupError:
                            pass
                        process.wait()
                    output.seek(0)
                    if code != 0:
                        raise ValueError("Scanner process failed.")
                    payload = json.loads(output.read(8_000_001))
                return scan_verdict(payload)

        except (
            OSError,
            ValueError,
            KeyError,
            TypeError,
            AttributeError,
            RecursionError,
            subprocess.TimeoutExpired,
        ):
            return {
                "status": "error",
                "findings": [],
                "message": "Security scan could not finish. Activation is blocked. Retry the scan; for a source installation, run uv sync --extra security. For a pip backend, install shinbot[security] in its environment.",
            }

    def template(self, value):
        return self.require({"template.json": packed(value).encode()})


def basic_check(files):
    """The desktop app does not include the scanner. Look for what a reader of the files could miss."""
    findings = []

    def found(severity, title, name, advice):
        findings.append(
            {
                "severity": severity,
                "title": title,
                "description": title,
                "file_path": name,
                "line_number": None,
                "remediation": advice,
            }
        )

    for name, content in sorted(files.items()):
        if content.startswith((b"MZ", b"\x7fELF", b"\xcf\xfa\xed\xfe", b"\xca\xfe\xba\xbe")):
            found("HIGH", "Contains a compiled program", name, "Only accept source files you can read.")
        text = content.decode("utf-8", errors="replace")
        if HIDDEN.search(text):
            found("HIGH", "Contains invisible or reordered text", name, "Remove hidden Unicode characters.")
        if REMOTE_SCRIPT.search(text):
            found("MEDIUM", "Downloads and runs a script", name, "Read the downloaded script first.")
        if CREDENTIALS.search(text):
            found("MEDIUM", "Mentions files that hold credentials", name, "Check why it needs them.")
    blocked = any(f["severity"] == "HIGH" for f in findings)
    return {
        "status": "blocked" if blocked else "unscanned",
        "findings": findings,
        "message": "The built-in check blocked this extension. Review the findings in Plugins."
        if blocked
        else "Not scanned: this app has only a basic check. Read the files and activate it only if you trust its author.",
    }


def scan_verdict(payload):
    if payload.get("version") != SCANNER_VERSION:
        raise ValueError("Scanner version does not match the pinned version.")
    data = payload["result"]
    if not isinstance(data.get("findings"), list) or any(
        not isinstance(f, dict)
        or f.get("severity") not in {"CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO", "SAFE"}
        for f in data["findings"]
    ):
        raise ValueError("Security report has an unknown finding format.")
    if data.get("analyzers_failed") or "static_analyzer" not in data.get("analyzers_used", []):
        raise ValueError("Security analysis was incomplete.")
    findings = [
        {
            key: item.get(key)
            for key in (
                "severity",
                "title",
                "description",
                "file_path",
                "line_number",
                "remediation",
            )
        }
        for item in data["findings"]
    ]
    blocked = any(str(f["severity"]).upper() in {"HIGH", "CRITICAL"} for f in findings)
    return {
        "status": "blocked" if blocked else "passed",
        "findings": findings,
        "message": "Security scan blocked this extension. Review the high or critical findings in Plugins."
        if blocked
        else "Local scan completed. Review any findings before activation; a scan cannot prove code is safe.",
    }
