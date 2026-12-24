"""Where this installation runs, and what its bots may run there.

The desktop app has no container around Computer, so anything a bot runs has the owner's full
account access. Code therefore stays off until the owner turns it on, and even then every
consequential command gets its own decision.
"""

import json
import os
import sys

SETTING = "host_code"
BLOCKED = (
    "Running code is turned off on this computer. Only the owner can turn it on, in Settings → "
    "Permissions. Browser, files, notes, jobs, skills and custom pages work without it."
)


def desktop_app():
    return os.getenv("SHINBOT_INSTALLATION") == "app"


def native():
    return os.getenv("SHINBOT_NATIVE_EXECUTION") == "1"


def computer_name():
    return {"darwin": "Mac", "win32": "Windows PC"}.get(sys.platform, "Linux computer")


def code_allowed(db):
    return not desktop_app() or db.setting(SETTING, False) is True


def starts_program(server):
    """Only a server known to be remote runs elsewhere. Leaving the transport out means stdio."""
    return not isinstance(server, dict) or server.get("transport") not in {"http", "sse"}


def executable(manifest):
    """Whether a plugin runs its own program, or its own script inside the signed-in app."""
    if manifest["kind"] in {"builtin", "channel"}:
        return False  # Shipped with ShinBot and compared byte for byte.
    ui = manifest.get("ui") or {}
    # Any kind can carry these, also a skill or a connection to a remote server.
    if manifest.get("hooks") or ui.get("pages") or ui.get("patches"):
        return True
    if manifest.get("server"):
        return starts_program(manifest["server"])
    return manifest["kind"] == "mcp" or bool(manifest.get("tools"))


def runs_code(db, tool, args):
    """Whether this action would run a program on the owner's computer."""
    if tool == "run_command":
        return True
    if tool == "plugins" and args.get("operation") == "connect_mcp":
        return starts_program(args.get("server"))
    if tool == "plugins" and args.get("operation") == "activate":
        plugin_id, version = args.get("id"), args.get("version")
    elif tool.startswith("plugin:"):
        _, plugin_id, version, _ = tool.split(":", 3)
    else:
        return False
    row = db.one("SELECT manifest FROM plugins WHERE id=? AND version=?", (plugin_id, version))
    return bool(row) and executable(json.loads(row["manifest"]))
