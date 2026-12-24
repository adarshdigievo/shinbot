"""Owner-managed standing approvals, separate from agent-editable task arguments."""

import hashlib
import json
import re
import shlex
import time

from .db import packed, uid
from .jobs import schedule_words


def outside_workspace(word):
    # An option can carry a path after "=" or glued on, as in --files0-from=/proc/1/environ or -I/etc.
    path = word.rsplit("=", 1)[-1] if word.startswith("-") else word
    if ":" in word or "\\" in word:
        return True  # A Windows drive, network share or alternate stream.
    return (
        ".." in path.split("/")
        or (path.startswith("/") and not (path + "/").startswith("/workspace/"))
        or (word.startswith("-") and "=" not in word and "/" in word)
    )


def guarded_action(tool, args):
    if tool == "desktop":
        return args.get("operation") not in {"observe", "screenshot"}
    if tool == "write_file":
        return True
    if tool == "run_command":
        command = args.get("command", "")
        # The shell expands globs, and paths outside the workspace reach /proc and other services' files.
        if any(character in command for character in "\n\r;&|><`$()*?[]{}~"):
            return True
        try:
            words = shlex.split(command)
        except ValueError:
            return True
        if any(outside_workspace(word) for word in words[1:]):
            return True
        # Everything beyond these read-only commands needs a separate decision in Auto.
        # Not Git: even its status runs programs that a repository's own settings name.
        return not (words and words[0] in {"pwd", "ls", "echo", "cat", "head", "tail", "wc"})
    return (
        tool in {"notes", "memory", "jobs", "bots", "plugins"}
        and args.get("operation")
        in {
            "delete",
            "forget",
            "pause",
            "save",
            "install",
            "activate",
            "connect_mcp",
            "install_skills",
            "import_source",
            "set_access",
            "save_template",
        }
        and not (tool == "notes" and args.get("operation") == "save")
    )


def leaves(value, path=()):
    if isinstance(value, dict):
        for key, item in value.items():
            yield from leaves(item, (*path, str(key)))
    elif isinstance(value, list):
        for item in value:
            yield from leaves(item, path)
    elif value is not None and value != "":
        yield path, value


def left_out(args, text, labels):
    """The values of a request that its text and labels leave out, and whether all of them fit."""
    more, complete = {}, True

    def said(value):
        if len(value) > 3:
            return any(value in part for part in (text, *labels))
        word = rf"(?<!\w){re.escape(value)}(?!\w)"  # "a" is part of almost any sentence.
        return value == text or any(re.search(word, label) for label in labels)

    for path, value in leaves(args):
        if path == ("operation",) or isinstance(value, str) and said(value):
            continue
        word = {True: "Yes", False: "No"}[value] if isinstance(value, bool) else str(value)
        name = " ".join(path[1:] or path).replace("_", " ").capitalize()
        if len(word) > 500 or len(more) >= 20 and name not in more or len(more.get(name, "")) > 1000:
            complete = False
        else:
            more[name] = f"{more[name]}, {word}" if name in more else word
    return [[name, value] for name, value in more.items()], complete


def describe_action(tool, args):
    """What an action does, in words. `text` holds the exact command or content to review.

    `more` lists what the words leave out. Without `complete` something is still missing, and the
    owner has to see the exact request before allowing it.
    """

    def value(key, default=""):
        found = args.get(key)
        return found if isinstance(found, str) else default if found is None else packed(found)

    operation, facts, said, text = value("operation"), [], [], ""
    if tool == "run_command":
        title, text = "Run a command", value("command")
    elif tool == "write_file":
        title, text = f"Write the file {value('path')}", value("content")
    elif tool == "read_file":
        title = f"Read the file {value('path')}"
    elif tool == "list_files":
        title = f"List the files in {value('path', '.') if value('path', '.') != '.' else 'the workspace'}"
    elif tool == "attach_file":
        title = f"Share the file {value('path')} in this chat"
    elif tool == "browser":
        title = {
            "goto": f"Open {value('url')}",
            "click": "Click on this page",
            "fill": "Type into this page",
            "press": f"Press {value('key')} on this page",
            "observe": "Look at the page",
            "tabs": "List the open tabs",
            "back": "Go back a page",
            "close": "Close the browser",
            "screenshot": "Take a screenshot of the page",
        }.get(operation, "Use the browser")
        text = value("text") if operation == "fill" else ""
        if value("selector"):
            facts.append(["Element", value("selector")])
    elif tool == "desktop":
        title = {
            "click": "Click on the desktop",
            "type": "Type on the desktop",
            "press": f"Press {value('key')} on the desktop",
            "scroll": "Scroll on the desktop",
            "launch": f"Open {value('application')} on the desktop",
            "observe": "Look at the desktop",
            "screenshot": "Take a screenshot of the desktop",
        }.get(operation, "Use the desktop")
        text = value("text")
    elif tool == "memory":
        title = {"remember": "Remember this", "forget": "Forget a memory"}.get(operation, "Search memories")
        text = value("text")
    elif tool == "notes":
        title = {"save": f"Save the note {value('title')}", "delete": "Delete a note"}.get(
            operation, "Search notes"
        )
        text = value("body")
    elif tool == "jobs":
        job = args.get("job") if isinstance(args.get("job"), dict) else {}
        title = {"create": f"Schedule {job.get('name', 'a job')}", "pause": "Pause a scheduled job"}.get(
            operation, "List scheduled jobs"
        )
        text = str(job.get("prompt", ""))
        if job:
            kind, spec, zone = job.get("kind", "cron"), job.get("spec", ""), job.get("timezone", "")
            words = schedule_words(kind, spec, zone)
            facts.append(["When", words or f"{spec} ({zone})"])
            said = [str(part) for part in (kind, spec, zone)] if words else []  # The words are exact.
    elif tool == "bots":
        profile = args.get("profile") if isinstance(args.get("profile"), dict) else {}
        title = {
            "save": f"{'Change' if value('id') else 'Create'} the bot {profile.get('name', '')}".strip(),
            "install": "Add bots from a template",
            "save_template": "Save a bot template",
            "export": "Export a bot",
            "templates": "List bot templates",
        }.get(operation, "List the bots")
        text = str(profile.get("instructions", ""))
    elif tool == "interface":
        page = args.get("page") if isinstance(args.get("page"), dict) else {}
        title = {
            "read": "Read the interface settings",
            "theme": "Change the theme",
            "layout": "Change the layout",
            "css": "Change the custom CSS",
            "save_page": f"Save the page {page.get('title') or page.get('id', '')}",
            "restore_data": f"Put back earlier data on the page {value('id')}",
            "edit_page": f"Edit the page {value('id')}",
            "remove_page": f"Remove the page {value('id')}",
            "set_data": f"Update data on the page {value('id')}",
            "undo": "Undo the last interface change",
        }.get(operation, "Read the interface")
        text = value("css") if operation == "css" else str(page.get("html") or "")
    elif tool == "plugins":
        subject = value("name") or value("id") or value("path")
        title = {
            "activate": f"Turn on the plugin {subject}",
            "install": f"Add the plugin {subject}",
            "stage": f"Prepare the plugin {subject}",
            "connect_mcp": f"Connect the tool server {subject}",
            "install_skills": "Install skills",
            "import_source": "Import an extension from a link",
            "inspect_source": "Inspect an extension link",
            "set_access": f"Change which bots can use {subject}",
            "learn": f"Save the procedure {subject}",
            "read_skill": f"Read the skill {subject}",
        }.get(operation, "Search plugins")
        server = args.get("server") if isinstance(args.get("server"), dict) else {}
        text = " ".join([str(server.get("command", "")), *map(str, server.get("args") or [])]).strip()
        text = text or str(server.get("url", "")) or value("command") or value("url")
        if operation == "activate":
            facts.append(["Version", value("version")])
    elif tool.startswith("plugin:"):
        _, plugin, version, name = tool.split(":", 3)
        title, text = f"Use {name.replace('_', ' ')} from {plugin}", packed(args) if args else ""
        facts.append(["Version", version])
    else:
        title = {
            "status": "Check its own status",
            "shinbot_help": "Read ShinBot help",
            "updates": "Check for updates",
        }.get(tool, f"Use {tool.replace('_', ' ')}")
    title, facts, whole = title[:300], [[k, str(v)[:500]] for k, v in facts if v], text
    text = text[:20000]
    if tool.startswith("plugin:"):
        more, complete = [], text == whole  # The text is the request itself.
    else:
        more, complete = left_out(args, text, [title, *(v for _, v in facts), *said])
    return {"title": title, "facts": facts, "text": text, "more": more, "complete": complete}


def exact_rule_key(tool, args):
    return hashlib.sha256(packed({"tool": tool, "args": args}).encode()).hexdigest()


def rule_for(tool, args):
    # Plugin identity includes its version and tool name; operation selects a built-in command.
    operation = (
        args.get("operation", "")
        if tool in {"browser", "desktop", "plugins", "memory", "jobs", "bots", "interface"}
        else ""
    )
    key = "command-v1:" + hashlib.sha256(packed({"tool": tool, "operation": operation}).encode()).hexdigest()
    name = {
        "run_command": "Run shell commands",
        "browser": "Browser action",
        "desktop": "Desktop action",
        "plugins": "Extension change",
        "memory": "Save a memory",
        "jobs": "Scheduled job",
        "bots": "Bot profile change",
        "interface": "Interface change",
    }.get(tool, tool)
    if tool.startswith("plugin:"):
        _, plugin, version, command = tool.split(":", 3)
        name = f"{plugin} {version} · {command}"
    label = f"{name}{' · ' + str(operation) if operation else ''} · any arguments"
    return key, label


class Approvals:
    def __init__(self, db):
        self.db = db

    def allows(self, task, tool, args, connection):
        key, _ = rule_for(tool, args)
        # Delegated tasks retain their inherited boundary; only owner approvals for that chat apply.
        global_scope = not task["parent_task_id"]
        return bool(
            connection.execute(
                "SELECT 1 FROM approval_rules WHERE rule_key IN (?,?) AND "
                "((scope='chat' AND task_id=?) OR (scope='always' AND ?))",
                (key, exact_rule_key(tool, args), task["id"], global_scope),
            ).fetchone()
        )

    def decide(self, action_id, approved, scope="once"):
        if scope not in ("once", "chat", "always") or (not approved and scope != "once"):
            raise ValueError("Choose Allow once, Allow for this chat, Always allow, or Decline.")
        with self.db.transaction() as db:
            action = db.execute("SELECT * FROM actions WHERE id=?", (action_id,)).fetchone()
            if not action or action["status"] != "pending" or action["expires"] <= time.time():
                raise ValueError("This approval is no longer pending.")
            task = db.execute("SELECT * FROM tasks WHERE id=?", (action["task_id"],)).fetchone()
            if not task or task["status"] in {"cancelled", "paused", "uncertain"}:
                raise ValueError("Resume this conversation before approving an action.")
            review = db.execute("SELECT * FROM action_reviews WHERE action_id=?", (action_id,)).fetchone()
            if approved and scope != "once" and review and review["once_only"]:
                raise ValueError("This action needs a separate decision. Choose Allow once.")
            if approved and scope != "once":
                key, label = rule_for(action["tool"], json.loads(action["args"]))
                db.execute(
                    "INSERT OR IGNORE INTO approval_rules VALUES (?,?,?,?,?,?,?)",
                    (
                        uid(),
                        scope,
                        action["task_id"] if scope == "chat" else "",
                        key,
                        label,
                        time.time(),
                        action_id,
                    ),
                )
            db.execute(
                "UPDATE actions SET status=? WHERE id=?", ("approved" if approved else "denied", action_id)
            )
            db.execute(
                "INSERT INTO action_reviews(action_id,approved) VALUES (?,?) ON CONFLICT(action_id) DO UPDATE SET approved=excluded.approved",
                (action_id, int(approved)),
            )
            db.execute(
                "UPDATE tasks SET status='running' WHERE id=? AND status='waiting'", (action["task_id"],)
            )

    def list(self):
        return self.db.all(
            "SELECT r.*,t.title AS chat_title,a.args FROM approval_rules r LEFT JOIN actions a ON a.id=r.action_id LEFT JOIN tasks t ON t.id=a.task_id ORDER BY r.created DESC"
        )

    def revoke(self, key):
        self.db.execute("DELETE FROM approval_rules WHERE id=?", (key,))
