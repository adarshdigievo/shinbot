"""Immutable file snapshots delivered through authenticated conversation routes."""

import base64
import hashlib
import mimetypes
import os
import re
import tempfile
import time
from pathlib import Path

from .db import uid
from .errors import Conflict, NotFound

MAX_FILE_BYTES = 10_000_000


def file_name(value):
    if not isinstance(value, str) or not value.strip() or len(value) > 180:
        raise ValueError("Give the attachment a filename of 1–180 characters.")
    if any(c in value for c in "/\\") or any(ord(c) < 32 or ord(c) == 127 for c in value):
        raise ValueError("Use a filename without folders or control characters.")
    if value in {".", ".."}:
        raise ValueError("Give the attachment a filename.")
    return value


def image_type(data):
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif"
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return "image/webp"
    return None


class FileStore:
    def __init__(self, root):
        self.root = Path(root)

    def path(self, digest):
        if not isinstance(digest, str) or not re.fullmatch(r"[a-f0-9]{64}", digest):
            raise ValueError("Invalid attachment identifier.")
        path = self.root / digest
        if path.is_symlink():
            raise ValueError("Attachment storage is invalid.")
        return path

    def put(self, data, name):
        name = file_name(name)
        if len(data) > MAX_FILE_BYTES:
            raise ValueError("Attachments can be up to 10 MB. Split or compress this file first.")
        digest = hashlib.sha256(data).hexdigest()
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        target = self.path(digest)
        if not target.exists():
            descriptor, temporary = tempfile.mkstemp(dir=self.root)
            try:
                with os.fdopen(descriptor, "wb") as output:
                    output.write(data)
                    output.flush()
                    os.fsync(output.fileno())
                os.replace(temporary, target)
            finally:
                Path(temporary).unlink(missing_ok=True)
        preview = image_type(data)
        return {
            "digest": digest,
            "name": name,
            "size": len(data),
            "mime_type": preview or mimetypes.guess_type(name)[0] or "application/octet-stream",
            "preview": bool(preview),
        }

    def release(self, db, digest):
        """Delete a stored file once no chat refers to it."""
        if not db.one(
            "SELECT 1 FROM uploads WHERE digest=? UNION ALL SELECT 1 FROM attachments WHERE digest=? LIMIT 1",
            (digest, digest),
        ):
            self.path(digest).unlink(missing_ok=True)

    def export(self, digest):
        with self.path(digest).open("rb") as source:
            data = source.read(MAX_FILE_BYTES + 1)
        if len(data) > MAX_FILE_BYTES or hashlib.sha256(data).hexdigest() != digest:
            raise ValueError("The saved attachment is damaged. Create a new attachment.")
        return {"data": base64.b64encode(data).decode()}


def attachment_view(row):
    return {
        **{key: row[key] for key in ("id", "action_id", "name", "size", "mime_type", "created")},
        "preview": bool(row["preview"]),
        "url": f"/api/tasks/{row['task_id']}/attachments/{row['id']}",
    }


def upload_view(row):
    return {
        **{key: row[key] for key in ("id", "name", "size", "mime_type", "created")},
        "preview": bool(row["preview"]),
        "url": f"/api/uploads/{row['id']}",
    }


def workspace_name(row):
    """Where the bot finds an uploaded file. Names that a system or shell would misread are simplified."""
    # Shortened first: what is left of a long name can be one of the names below.
    name = re.sub(r"[^\w.()\- ]+", "_", row["name"]).strip(" .")[-120:].strip(" .") or "file"
    # Windows opens a device for these names, whatever follows the first dot.
    if re.match(r"(con|prn|aux|nul|(com|lpt)[0-9¹²³])\s*(\.|$)", name, re.I):
        name = "_" + name
    return f"uploads/{row['id'][:8]}/{name}"


class Uploads:
    """Files the owner attaches to a message. They wait here until the message is sent."""

    LIMIT = 10

    def __init__(self, db, files):
        self.db, self.files = db, files

    def add(self, name, data):
        if not data:
            raise ValueError("This file is empty.")
        saved = self.files.put(data, name)
        key = uid()
        self.db.execute(
            "INSERT INTO uploads VALUES (?,NULL,NULL,?,?,?,?,?,?)",
            (
                key,
                saved["digest"],
                saved["name"],
                saved["mime_type"],
                saved["size"],
                int(saved["preview"]),
                time.time(),
            ),
        )
        return upload_view(self.get(key))

    def get(self, key):
        row = self.db.one("SELECT * FROM uploads WHERE id=?", (key,))
        if not row:
            raise NotFound("This file is no longer available. Attach it again.")
        return row

    def discard(self, key):
        """Drop a file the owner removed from an unsent message."""
        row = self.get(key)
        if row["message_id"]:
            raise Conflict("This file was already sent.")
        self.db.execute("DELETE FROM uploads WHERE id=? AND message_id IS NULL", (key,))
        self.files.release(self.db, row["digest"])

    def claim(self, sql, keys, task_id, message_id):
        if len(keys) > self.LIMIT or len(set(keys)) != len(keys):
            raise ValueError(f"Attach up to {self.LIMIT} files to one message.")
        for key in keys:
            if not sql.execute(
                "UPDATE uploads SET task_id=?,message_id=? WHERE id=? AND message_id IS NULL",
                (task_id, message_id, key),
            ).rowcount:
                raise ValueError("An attached file is no longer available. Attach it again.")

    def copy(self, keys):
        """The same files for another message, when the owner retries one."""
        copies = []
        for key in keys:
            row = self.get(key)
            copies.append(uid())
            self.db.execute(
                "INSERT INTO uploads VALUES (?,NULL,NULL,?,?,?,?,?,?)",
                (
                    copies[-1],
                    *(row[k] for k in ("digest", "name", "mime_type", "size", "preview")),
                    time.time(),
                ),
            )
        return copies

    def prune(self, age=86400):
        """Forget files that were attached but never sent."""
        for row in self.db.all(
            "SELECT id,digest FROM uploads WHERE message_id IS NULL AND created<?", (time.time() - age,)
        ):
            self.db.execute("DELETE FROM uploads WHERE id=? AND message_id IS NULL", (row["id"],))
            self.files.release(self.db, row["digest"])


class Attachments:
    def __init__(self, db, root):
        self.db, self.files = db, FileStore(root)

    def existing(self, action_id):
        row = self.db.one("SELECT * FROM attachments WHERE action_id=?", (action_id,))
        return attachment_view(row) if row else None

    def publish(self, action, file, exported):
        if existing := self.existing(action["id"]):
            return existing
        encoded = exported.get("data", "")
        if not isinstance(encoded, str) or len(encoded) > (MAX_FILE_BYTES + 2) // 3 * 4:
            raise ValueError("Attachment exceeds 10 MB.")
        data = base64.b64decode(encoded, validate=True)
        if hashlib.sha256(data).hexdigest() != file["digest"]:
            raise ValueError("Attachment transfer could not be verified. Try again.")
        saved = self.files.put(data, file["name"])
        self.db.execute(
            "INSERT OR IGNORE INTO attachments VALUES (?,?,?,?,?,?,?,?,?)",
            (
                uid(),
                action["id"],
                action["task_id"],
                saved["digest"],
                saved["name"],
                saved["mime_type"],
                saved["size"],
                int(saved["preview"]),
                time.time(),
            ),
        )
        return self.existing(action["id"])
