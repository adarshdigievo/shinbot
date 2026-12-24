"""Organizing, retrying, reopening and deleting chats, and the files owners attach to them."""

import httpx
import pytest

from shinbot.attachments import workspace_name
from shinbot.db import uid

PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 40


def start(owner, content="Hello", **extra):
    return owner.post("/api/tasks", json={"content": content, "request_id": uid(), **extra}).json()


def finish(core, task, status="completed", **values):
    core.db.execute("UPDATE tasks SET status=? WHERE id=?", (status, task["id"]))
    core.db.execute("UPDATE messages SET status=?,error=? WHERE task_id=?", (status, values.get("error"), task["id"]))


def upload(owner, name="photo.png", data=PNG):
    return owner.post("/api/uploads", params={"name": name}, content=data)


def test_rename_pin_and_archive_keep_a_chats_place(owner):
    first, second = start(owner, "First"), start(owner, "Second")
    changed = owner.patch(f"/api/tasks/{first['id']}", json={"title": " Trip ", "pinned": True}).json()
    assert changed["title"] == "Trip" and changed["pinned"] == 1
    assert [t["id"] for t in owner.get("/api/tasks").json()] == [first["id"], second["id"]]
    owner.patch(f"/api/tasks/{first['id']}", json={"archived": True})
    assert [t["id"] for t in owner.get("/api/tasks").json()] == [second["id"]]
    assert [t["id"] for t in owner.get("/api/tasks?archived=true").json()] == [first["id"]]
    assert owner.get("/api/tasks/search?q=Trip").json()["items"][0]["id"] == first["id"]
    assert owner.patch(f"/api/tasks/{first['id']}", json={"title": "  "}).status_code == 400
    assert owner.patch(f"/api/tasks/{first['id']}", json={"status": "failed"}).status_code == 422
    assert owner.patch("/api/tasks/missing", json={"pinned": True}).status_code == 404


def test_deleting_a_chat_removes_its_messages_and_files(owner, application):
    core = application.state.core
    file, shared = upload(owner).json(), upload(owner, "copy.png").json()
    task = start(owner, uploads=[file["id"]])
    assert owner.delete(f"/api/tasks/{task['id']}").status_code == 409
    finish(core, task)
    digest = core.uploads.get(file["id"])["digest"]
    assert owner.delete(f"/api/tasks/{task['id']}").status_code == 200
    assert owner.get(f"/api/tasks/{task['id']}").status_code == 404
    assert not core.db.all("SELECT * FROM messages") and owner.get(file["url"]).status_code == 404
    assert core.attachments.files.path(digest).exists()  # Another message still uses the same bytes.
    owner.delete(f"/api/uploads/{shared['id']}")
    assert not core.attachments.files.path(digest).exists()


def test_uploads_belong_to_one_message_and_are_served_safely(owner):
    image, page = upload(owner).json(), upload(owner, "page.html", b"<script>1</script>").json()
    assert image["preview"] is True and page["preview"] is False
    task = start(owner, uploads=[image["id"], page["id"]])
    message = owner.get(f"/api/tasks/{task['id']}").json()["messages"][0]
    assert [f["name"] for f in message["uploads"]] == ["photo.png", "page.html"]
    served = owner.get(page["url"])
    assert served.headers["content-type"] == "application/octet-stream"
    assert "attachment" in served.headers["content-disposition"]
    assert served.headers["content-security-policy"] == "sandbox; default-src 'none'"
    assert owner.get(image["url"]).headers["content-type"] == "image/png"
    assert owner.delete(f"/api/uploads/{image['id']}").status_code == 409
    again = owner.post("/api/tasks", json={"content": "x", "request_id": uid(), "uploads": [image["id"]]})
    assert again.status_code == 400 and "no longer available" in again.json()["detail"]


def test_upload_limits_apply_before_and_after_sign_in(owner):
    assert upload(owner, data=b"x" * 9_000_000).status_code == 200
    assert upload(owner, data=b"x" * 10_000_001).status_code == 413
    assert upload(owner, data=b"").status_code == 400
    assert upload(owner, "../x").status_code == 400
    owner.headers.pop("Authorization")
    assert upload(owner).status_code == 401


def test_workspace_names_are_plain():
    row = {"id": "abcdef1234567890", "name": 'a:b*"c|d?.txt'}
    assert workspace_name(row) == "uploads/abcdef12/a_b_c_d_.txt"
    assert workspace_name({**row, "name": "..."}) == "uploads/abcdef12/file"


async def test_the_model_gets_images_and_workspace_paths(application, monkeypatch):
    core = application.state.core
    image = core.uploads.add("photo.png", PNG)
    text = core.uploads.add("notes.txt", b"hello")
    task = core.tasks.create("Look", uploads=[image["id"], text["id"]])
    saved = []

    async def remote(service, path, body=None, **kwargs):
        saved.append((service, path, body["path"]))
        return {}

    monkeypatch.setattr(core, "remote", remote)
    row = core.db.one(
        "SELECT m.*,t.workspace_path FROM messages m JOIN tasks t ON t.id=m.task_id WHERE t.id=?", (task["id"],)
    )
    content = await core.message_content(row)
    assert [item[:2] for item in saved] == [("computer", "/uploads")] * 2
    assert len(content["images"]) == 1 and content["images"][0]["mimeType"] == "image/png"
    assert content["content"].startswith("Look") and saved[1][2] in content["content"]


def test_retry_sends_the_last_message_and_its_files_again(owner, application):
    core = application.state.core
    file = upload(owner).json()
    task = start(owner, "Try me", uploads=[file["id"]])
    assert owner.post(f"/api/tasks/{task['id']}/retry", json={"request_id": "r1"}).status_code == 409
    finish(core, task, "failed", error="No connection")
    first = owner.post(f"/api/tasks/{task['id']}/retry", json={"request_id": "r1"}).json()
    assert owner.post(f"/api/tasks/{task['id']}/retry", json={"request_id": "r1"}).json()["id"] == first["id"]
    detail = owner.get(f"/api/tasks/{task['id']}").json()
    assert [m["content"] for m in detail["messages"]] == ["Try me", "Try me"]
    assert detail["status"] == "queued" and detail["messages"][1]["uploads"][0]["name"] == "photo.png"


@pytest.mark.parametrize("still", ["nothing", "action", "runtime"])
def test_a_stopped_chat_continues_once_everything_has_ended(owner, application, monkeypatch, still):
    core = application.state.core
    task = start(owner)
    calls = []

    async def remote(service, path, body=None, **kwargs):
        calls.append((service, path))
        return {}

    async def abort(task_id):
        if still == "runtime":
            raise httpx.ConnectError("down")
        core.db.execute("DELETE FROM pending_aborts")
        return True

    monkeypatch.setattr(core, "remote", remote)
    monkeypatch.setattr(core.coordinator, "abort_task", abort)
    owner.post(f"/api/tasks/{task['id']}/cancel")
    assert owner.get(f"/api/tasks/{task['id']}").json()["status"] == "cancelled"
    if still == "action":
        core.db.execute(
            "INSERT INTO actions VALUES ('a',?,'e','run_command','{}','h','executing',NULL,NULL,1,2)", (task["id"],)
        )
    result = owner.post(f"/api/tasks/{task['id']}/messages", json={"content": "Go on", "request_id": "next"})
    if still == "nothing":
        assert result.status_code == 200, result.text
        assert calls[-2:] == [("computer", "/resume"), ("browser", "/resume")]
        assert owner.get(f"/api/tasks/{task['id']}").json()["status"] == "queued"
    else:
        assert result.status_code == 409 and "still stopping" in result.json()["detail"]
        assert ("computer", "/resume") not in calls


def test_waiting_approvals_are_described_in_words(owner, application):
    from shinbot.approvals import describe_action

    assert describe_action("run_command", {"command": "rm -rf build"}) == {
        "title": "Run a command",
        "facts": [],
        "text": "rm -rf build",
        "more": [],
        "complete": True,
    }
    # What the words leave out is listed, and a cut request says so.
    grant = {"operation": "save", "profile": {"name": "Ann", "grants": {"browser": True}}}
    assert describe_action("bots", grant)["more"] == [["Grants browser", "Yes"]]
    access = {"operation": "set_access", "id": "notes-kit", "access": {"mode": "bots", "bots": ["a1b2"]}}
    assert ["Bots", "a1b2"] in describe_action("plugins", access)["more"]
    long = describe_action("write_file", {"path": "a.py", "content": "x" * 26000 + "EVIL"})
    assert not long["complete"] and "EVIL" not in long["text"]
    assert not describe_action("plugin:a:1.0.0:b", {"text": "x" * 20001})["complete"]
    job = {"name": "Digest", "prompt": "Summarize", "spec": "0 8 * * *", "timezone": "UTC"}
    described = describe_action("jobs", {"operation": "create", "job": job})
    assert described["title"] == "Schedule Digest" and described["facts"] == [["When", "Every day at 08:00 (UTC)"]]
    for kind, spec, words in (
        ("cron", "30 8 * * 1-5", "Weekdays at 08:30 (UTC)"),
        ("cron", "5 17 * * 0", "Every Sunday at 17:05 (UTC)"),
        ("interval", "7200", "Every 2 hours"),
        ("interval", "86400", "Every day"),
    ):
        described = describe_action("jobs", {"operation": "create", "job": {**job, "kind": kind, "spec": spec}})
        assert described["facts"] == [["When", words]] and described["more"] == [], described
    # A schedule without plain words is shown as it was written.
    odd = describe_action("jobs", {"operation": "create", "job": {**job, "kind": "cron", "spec": "*/5 8 1 * *"}})
    assert odd["facts"] == [["When", "*/5 8 1 * * (UTC)"]] and odd["more"] == [["Kind", "cron"]]
    # Arguments come from a model, so every type must be describable.
    for tool in ("run_command", "browser", "jobs", "bots", "plugins", "interface", "plugin:a:1.0.0:b", "other"):
        for args in ({}, {"operation": "save"}, {"command": 1, "job": [], "server": "x", "page": 3, "url": None}):
            assert isinstance(describe_action(tool, args)["title"], str)
