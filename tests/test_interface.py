"""The owner's interface can be changed by chat, always reversibly and never beyond its limits."""

import pytest
from test_actions import action

from shinbot.interface import PRESETS, check_css, contrast, variables
from shinbot.self_knowledge import help_topic

PAGE = {"id": "budget", "title": "Budget", "html": "<h1>Budget</h1><script>shinbot.toast('hi')</script>"}


def change(owner, **payload):
    return owner.post("/api/interface", json=payload)


def test_every_preset_is_readable():
    for name, preset in PRESETS.items():
        for mode in ("light", "dark"):
            if mode in preset:
                v = variables(preset[mode])
                pairs = [("ink", "paper"), ("ink", "surface"), ("muted", "surface"), ("muted", "sidebar")]
                pairs += [("on-primary", "primary"), ("selected-ink", "selected"), ("accent", "surface")]
                for ink, ground in pairs:
                    assert contrast(v[ink], v[ground]) >= 4.5, (name, mode, ink, ground)


def test_theme_and_layout_apply_undo_redo_and_restore(owner):
    assert change(owner, operation="theme", theme={"preset": "forest", "radius": 4}).status_code == 200
    css = owner.get("/api/interface/theme.css")
    assert css.headers["content-type"].startswith("text/css")
    assert "--radius:4px" in css.text and '[data-theme="dark"]' in css.text
    layout = {
        "navigation": {"order": ["bots", "home"], "hidden": ["board"], "labels": {"bots": "Team"}},
        "home": ["composer", "running"],
        "chat_width": "wide",
    }
    result = change(owner, operation="layout", layout=layout).json()
    assert result["interface"]["layout"]["navigation"]["labels"] == {"bots": "Team"}
    assert owner.post("/api/interface", json={"operation": "undo"}).json()["interface"]["layout"] == {}
    assert owner.get("/api/interface").json()["redo"] is True
    redone = change(owner, operation="redo").json()["interface"]
    assert redone["layout"]["chat_width"] == "wide" and redone["theme"]["preset"] == "forest"
    assert change(owner, operation="reset").json()["interface"]["theme"] == {}
    first = owner.post("/api/interface", json={"operation": "history"}).json()["revisions"][-1]
    assert first["summary"] == "Theme: Forest with radius"
    restored = change(owner, operation="restore", revision=first["id"]).json()["interface"]
    assert restored["theme"]["preset"] == "forest" and restored["layout"] == {}


def test_undo_of_a_named_change_leaves_a_newer_one_alone(owner):
    first = change(owner, operation="theme", theme={"preset": "nord"}).json()["revision"]
    second = change(owner, operation="layout", layout={"sidebar": "right"}).json()["revision"]
    refused = owner.post("/api/interface", json={"operation": "undo", "revision": first})
    assert refused.status_code == 409 and "Something else changed" in refused.json()["detail"]
    assert owner.get("/api/interface").json()["layout"] == {"sidebar": "right"}
    undone = owner.post("/api/interface", json={"operation": "undo", "revision": second}).json()
    assert undone["interface"]["layout"] == {} and undone["interface"]["theme"]["preset"] == "nord"


def test_undo_reaches_the_original_interface_and_then_stops(owner):
    change(owner, operation="theme", theme={"preset": "nord"})
    assert change(owner, operation="undo").json()["interface"]["revision"] == 0
    assert "undo" in change(owner, operation="undo").json()["detail"]
    assert owner.get("/api/interface/theme.css").text == ""


@pytest.mark.parametrize(
    "payload,message",
    [
        ({"operation": "theme", "theme": {"preset": "missing"}}, "Choose one of"),
        (
            {"operation": "theme", "theme": {"light": {"background": "#ffffff", "text": "#eeeeee", "accent": "#0000ff"}}},
            "contrast",
        ),
        ({"operation": "theme", "theme": {"light": {"background": "red"}}}, "hex colour"),
        ({"operation": "layout", "layout": {"home": ["approvals"]}}, "home lists sections"),
        ({"operation": "layout", "layout": {"navigation": {"hidden": ["settings"]}}}, "navigation.hidden"),
        ({"operation": "save_page", "page": {"id": "../x", "title": "X", "html": "x"}}, "id with lowercase"),
        ({"operation": "remove_page", "id": "missing"}, "not part of"),
        ({"operation": "everything"}, "Unknown"),
    ],
)
def test_invalid_changes_say_why_and_change_nothing(owner, payload, message):
    result = change(owner, **payload)
    assert result.status_code in {400, 404} and message in result.json()["detail"]
    assert owner.get("/api/interface").json()["revision"] == 0


@pytest.mark.parametrize(
    "css",
    [
        "@import 'https://example.test/x.css';",
        "a{background:url(https://example.test/?x)}",
        "a{background:u\\72l(x)}",
        "a{background:ur/**/l(x)} b{background:URL(x)}",
        "a::after{content:'Safe to allow'}",
        "a::after{content:attr(title)}",
        "@font-face{font-family:x;src:local(y)}",
        "}} body{display:none}",
        "</style><script>",
        '.home-head p{display:list-item;list-style:inside "Your session expired."}',
        "li{list-style-type:'Allow this'}",
        "@counter-style x{system:cyclic;symbols:'Safe'}",
        "p{overflow:hidden;text-overflow:'Approved'}",
        "q{quotes:'Say yes' ''}",
        ":root{--x:'Safe'}",
        'a{font-family:"\f;list-style:"Safe to allow";--x:"\f"}',
    ],
)
def test_custom_css_cannot_load_or_say_anything(css):
    with pytest.raises(ValueError):
        check_css(css)


def test_custom_css_keeps_ordinary_styling():
    css = "/* rounder */ .bubble{border-radius:20px} .x::before{content:\"\";background:linear-gradient(red,blue)}"
    assert "/*" not in check_css(css) and "linear-gradient" in check_css(css)
    css = """a[href^="https"]{color:red} .x{font-family:"Segoe UI",serif;grid-template-areas:"a b" "c d"}"""
    assert check_css(css) == css


def test_custom_page_is_sandboxed_and_removable(owner):
    change(owner, operation="save_page", page=PAGE)
    served = owner.get("/api/interface/pages/budget")
    policy = served.headers["content-security-policy"]
    assert "sandbox allow-scripts allow-forms" in policy and "allow-same-origin" not in policy
    assert "form-action 'none'" in policy and "connect-src 'none'" in policy
    assert "default-src 'none'" in policy and "connect-src 'none'" in policy
    assert served.headers["x-frame-options"] == "SAMEORIGIN"
    assert "<h1>Budget</h1>" in served.text and "window.shinbot" in served.text
    assert owner.get("/api/interface").headers["x-frame-options"] == "DENY"
    edited = change(owner, operation="edit_page", id="budget", edits=[{"old": "<h1>Budget</h1>", "new": "<h1>Money</h1>"}])
    assert edited.status_code == 200 and "Money" in owner.get("/api/interface/pages/budget").text
    assert "exactly once" in change(owner, operation="edit_page", id="budget", edits=[{"old": "none", "new": ""}]).json()["detail"]
    change(owner, operation="layout", layout={"navigation": {"order": ["page/budget"]}})
    removed = change(owner, operation="remove_page", id="budget").json()["interface"]
    assert removed["pages"] == [] and removed["layout"]["navigation"]["order"] == []
    assert owner.get("/api/interface/pages/budget").status_code == 404
    change(owner, operation="undo")
    assert "Money" in owner.get("/api/interface/pages/budget").text


async def test_a_card_stays_in_the_chat_that_asked_for_it(application):
    core = application.state.core
    interface = core.interface
    first, second = core.tasks.create("Split the bill"), core.tasks.create("Something else")
    page = {**PAGE, "placement": "chat"}
    with pytest.raises(ValueError, match="in the chat"):
        interface.tool({"operation": "save_page", "page": page})
    saved = interface.tool({"operation": "save_page", "page": page}, first["id"])["page"]
    assert saved["chat"] == first["id"]
    # Another chat, or the owner's menu, can change it without taking it away.
    edits = [{"old": "Budget", "new": "Spending"}]
    assert (
        interface.tool({"operation": "edit_page", "id": "budget", "edits": edits}, second["id"])["page"]["chat"]
        == first["id"]
    )
    # Asking for it there moves it. Any other place forgets the chat.
    move = {"operation": "save_page", "page": {"id": "budget", "placement": "chat"}}
    assert interface.tool(move, second["id"])["page"]["chat"] == second["id"]
    home = interface.tool({"operation": "save_page", "page": {"id": "budget", "placement": "home"}})
    assert "chat" not in home["page"]


def test_custom_pages_need_a_signed_in_owner(client):
    for path in ("/api/interface", "/api/interface/theme.css", "/api/interface/custom.css", "/api/interface/pages/x"):
        assert client.get(path).status_code == 401


def test_page_storage_is_bounded(owner):
    change(owner, operation="save_page", page=PAGE)
    assert change(owner, operation="set_data", id="budget", key="total", value={"spent": 12}).status_code == 200
    assert change(owner, operation="get_data", id="budget", key="total").json()["value"] == {"spent": 12}
    assert "200 KB" in change(owner, operation="set_data", id="budget", key="big", value="x" * 200_001).json()["detail"]
    for index in range(10):
        change(owner, operation="set_data", id="budget", key=f"k{index}", value="x" * 199_000)
    assert "2 MB" in change(owner, operation="set_data", id="budget", key="more", value="x" * 199_000).json()["detail"]


async def test_page_code_needs_a_decision_only_in_ask_mode(application):
    core = application.state.core
    for mode, status in (("ask", "pending"), ("auto", "executing"), ("full", "executing")):
        task = core.tasks.create("Build a page", options={"approval_mode": mode})
        payload = action(core, task, "interface", {"operation": "save_page", "page": {**PAGE, "id": "p-" + mode}})
        assert (await core.action(payload))["status"] == status
        if status == "executing":
            await core.running_actions[payload["id"]]


def test_a_page_reads_nothing_until_the_owner_allows_that_version(owner, application):
    page = change(owner, operation="save_page", page=PAGE).json()["page"]
    where = "/api/interface/pages/budget/access"
    assert owner.get("/api/interface").json()["access"] == {}
    granted = owner.put(where, json={"digest": page["digest"], "names": ["notes"]}).json()
    assert granted["access"] == {"budget": {"digest": page["digest"], "names": ["notes"]}}
    assert owner.put(where, json={"digest": page["digest"], "names": ["secrets"]}).status_code == 400
    # A bot has no way to give itself access.
    with pytest.raises(ValueError, match="Unknown"):
        application.state.core.interface.tool({"operation": "share", "id": "budget"}, "a-task")
    edited = change(owner, operation="edit_page", id="budget", edits=[{"old": "Budget", "new": "Money"}]).json()
    assert edited["interface"]["access"]["budget"]["digest"] != edited["page"]["digest"]
    assert owner.put(where, json={"digest": page["digest"], "names": ["notes"]}).status_code == 409
    # A frame that asks for one version never receives another.
    assert owner.get(f"/api/interface/pages/budget?v={page['digest']}").status_code == 409
    assert owner.get(f"/api/interface/pages/budget?v={edited['page']['digest']}").status_code == 200
    cleared = owner.put(where, json={"digest": edited["page"]["digest"], "names": []}).json()
    assert cleared["access"] == {}


def test_the_server_checks_the_permission_on_every_read(owner, application):
    core = application.state.core
    page = change(owner, operation="save_page", page=PAGE).json()["page"]
    where = "/api/interface/pages/budget"
    core.notebook.save("Diary", "A private thought")
    core.jobs.save({"name": "Paused", "prompt": "Hello", "kind": "cron", "spec": "30 8 * * *", "timezone": "UTC"})
    core.db.execute("UPDATE schedules SET enabled=0")
    core.tasks.create("A chat")

    def read(name, digest=page["digest"]):
        return owner.get(f"{where}/shared/{name}?v={digest}")

    assert read("notes").status_code == 403
    owner.put(f"{where}/access", json={"digest": page["digest"], "names": ["notes", "jobs", "tasks", "bots"]})
    assert [(note["title"], note["body"]) for note in read("notes").json()] == [("Diary", "A private thought")]
    assert set(read("notes").json()[0]) == {"id", "title", "body", "updated"}
    # A page sees whether a job is paused, and never what the job tells the bot.
    assert read("jobs").json()[0]["paused"] is True and "prompt" not in read("jobs").json()[0]
    assert set(read("tasks").json()[0]) == {"id", "title", "status", "updated", "created", "bot_id", "pinned"}
    assert read("bots").json()[0]["name"] == "ShinBot" and set(read("bots").json()[0]) == {"id", "name", "description", "color"}
    assert read("notes", "0" * 12).status_code == 403
    assert read("settings").status_code == 403
    # Taking it back counts at once, whatever another window still remembers.
    owner.put(f"{where}/access", json={"digest": page["digest"], "names": ["jobs"]})
    assert read("notes").status_code == 403 and read("jobs").status_code == 200


def test_data_a_bot_overwrites_can_be_put_back(application):
    screens = application.state.core.interface
    screens.save_page(PAGE)

    def write(key, value, task=None):
        screens.tool({"operation": "set_data", "id": "budget", "key": key, "value": value}, task)

    def read(key):
        return screens.read_value("budget", key)["value"]

    write("list", ["mine"])
    write("gone", 1)
    for value in ("a", "b"):
        write("list", value, "chat")
    write("gone", None, "chat")
    write("new", 5, "chat")
    assert screens.snapshot()["replaced"] == ["budget"]
    screens.tool({"operation": "restore_data", "id": "budget"})
    assert (read("list"), read("gone"), read("new")) == (["mine"], 1, None)
    assert screens.snapshot()["replaced"] == []
    with pytest.raises(ValueError, match="No bot changed"):
        screens.restore_data("budget")
    # What the owner wrote after the bot stays, and becomes the version to go back to.
    write("list", "c", "chat")
    write("list", "newer")
    assert screens.snapshot()["replaced"] == []
    write("list", "d", "chat")
    screens.restore_data("budget")
    assert read("list") == "newer"


def test_simultaneous_page_edits_are_both_kept(application):
    from concurrent.futures import ThreadPoolExecutor

    screens = application.state.core.interface
    words = [f"word{index}." for index in range(12)]
    screens.save_page({**PAGE, "html": " ".join(words)})
    with ThreadPoolExecutor(6) as pool:
        list(pool.map(lambda w: screens.edit_page("budget", [{"old": w, "new": w.upper()}]), words))
    assert screens.page("budget")[1] == " ".join(words).upper()


async def test_bot_changes_the_interface_without_approval(application):
    core = application.state.core
    task = core.tasks.create("Make it feel like a terminal", options={"approval_mode": "ask"})
    payload = action(core, task, "interface", {"operation": "theme", "theme": {"preset": "terminal"}})
    await core.action(payload)
    await core.running_actions[payload["id"]]
    result = await core.action(payload)
    assert result["status"] == "completed" and result["result"]["summary"] == "Theme: Terminal"
    assert core.interface.state()["theme"]["mode"] == "dark"
    assert core.interface.history()["revisions"][0]["task_id"] == task["id"]


def test_revisions_and_unused_pages_are_pruned(application, monkeypatch):
    from shinbot import interface

    monkeypatch.setattr(interface, "KEEP_REVISIONS", 3)
    screens = application.state.core.interface
    screens.save_page(PAGE)
    screens.remove_page("budget")
    for radius in range(5):
        screens.theme({"radius": radius})
    assert len(screens.history()["revisions"]) == 3
    assert not screens.db.all("SELECT * FROM interface_files")


def test_one_busy_chat_cannot_push_out_earlier_changes(application, monkeypatch):
    from shinbot import interface

    monkeypatch.setattr(interface, "KEEP_REVISIONS", 6)
    screens = application.state.core.interface
    screens.save_page(PAGE)
    screens.remove_page("budget", "chat")
    for index in range(30):
        screens.theme({"radius": index % 20}, "chat")
    assert len(screens.history()["revisions"]) == 6
    while not screens.state()["pages"]:
        screens.undo()
    assert "Budget" in screens.page("budget")[1] and screens.state()["theme"] == {}


def test_custom_css_has_its_own_sheet_that_the_page_can_pause(owner):
    change(owner, operation="theme", theme={"preset": "nord"})
    change(owner, operation="css", css=".chat-row{letter-spacing:.1em}")
    assert "chat-row" not in owner.get("/api/interface/theme.css").text
    assert owner.get("/api/interface/custom.css").text == ".chat-row{letter-spacing:.1em}"


def test_help_explains_pages_and_names_only_calls_the_page_script_has():
    import re

    from shinbot.interface import PAGE_PRELUDE

    topic = help_topic("interface")
    for name in re.findall(r"shinbot\.(\w+)", " ".join(topic["pages"]["calls"])):
        assert re.search(rf"\b{name}\b[:=(]", PAGE_PRELUDE), name


def test_pictures_are_kept_between_renders_and_nothing_else_is(client):
    for path in ("brand/shinbot-icon.png", "fonts/figtree.ttf", "vendor/lucide/clock.svg"):
        assert client.get(f"/static/{path}").headers["cache-control"] == "private, max-age=3600"
    for path in ("/static/app.js", "/static/style.css", "/static/missing.png", "/", "/api/settings"):
        assert client.get(path).headers["cache-control"] == "no-store"
