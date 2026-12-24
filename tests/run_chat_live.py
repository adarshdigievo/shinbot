"""Use a chat the way a person does: watch a reply arrive, attach files, manage chats, and jump by keyboard."""

import base64
import re

from journey import launch_browser, open_view
from local_stack import ROOT, local_stack
from playwright.sync_api import expect, sync_playwright

OUT = ROOT / "tmp/reference/production/chat-live"
BUDGET = re.compile(r"/api/uploads\?name=budget\.csv")
PIXEL = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="
)
# What the desktop app gives the page. Calls are kept so the test can read them back.
DESKTOP = """
(() => {
  let state = {mode:'ask', channel:'stable', status:'available', current:'0.1.0', available:'0.2.0', percent:0, notes:'Faster start.', error:'', checkedAt:Date.now()}, changed = [];
  const calls = window.desktopCalls = [];
  const set = next => {state = {...state, ...next};changed.forEach(fn => fn(state));return Promise.resolve(state);};
  window.shinbotDesktop = {version:'0.1.0', platform:'win32', mode:'local',
    updates:{get:() => Promise.resolve(state), setMode:mode => set({mode}), setChannel:channel => set({channel}), check:() => set({status:'current'}),
      install:() => {calls.push('install');return set({status:'ready'});}, onChange:fn => {changed.push(fn);return () => {changed = changed.filter(item => item !== fn);};}},
    connection:{get:() => Promise.resolve({mode:'local'}), choose:() => {calls.push('connection');}}, openLogs:() => {calls.push('logs');},
    setBadge:count => {calls.push('badge:' + count);}, setBusy:busy => {calls.push('busy:' + busy);}};
})();
"""


def reply_arrives_live(stack, page):
    """The words show up as they are written, keep what the reader opened, and end as one saved reply."""
    page.locator("#prompt").fill("Night train or flight? fixture-markdown")
    page.locator("#prompt").press("Enter")
    writing = page.locator(".message.writing")
    expect(writing).to_contain_text("overnight train", timeout=30000)
    early = len(writing.inner_text())
    steps = page.locator(".steps")
    expect(steps.locator(":scope > summary")).to_contain_text("Worked through 3 steps")
    steps.locator(":scope > summary").click()
    steps.locator(".tool-item summary").first.click()
    page.wait_for_timeout(700)
    assert writing.count() == 0 or len(writing.inner_text()) > early, "The reply stopped growing"
    page.screenshot(path=str(OUT / "writing.png"))
    reply = page.locator(".message.assistant:not(.writing)")
    expect(reply).to_contain_text("which name to use", timeout=30000)
    expect(writing).to_have_count(0)
    expect(reply.locator("table")).to_be_visible()
    expect(steps).to_have_attribute("open", "")
    expect(steps.locator(".tool-item").first).to_have_attribute("open", "")
    page.screenshot(path=str(OUT / "reply.png"))
    print("PASS a reply arrives live and settles without losing the reader's place", flush=True)


def until(page, seen):
    for _ in range(100):
        if seen:
            return
        page.wait_for_timeout(100)
    raise AssertionError("The upload did not start")


def attach_files(stack, page):
    page.locator("#new-task").click()
    slow = []
    page.route(BUDGET, lambda route: slow.append(route))
    page.locator("#composer input[type=file]").set_input_files(
        [
            {"name": "receipt.png", "mimeType": "image/png", "buffer": PIXEL},
            {"name": "budget.csv", "mimeType": "text/csv", "buffer": b"item,cost\ntrain,89\n"},
        ]
    )
    chips = page.locator("#composer [data-files] li")
    expect(chips).to_have_count(2)
    page.get_by_role("button", name="Remove receipt.png").click()
    expect(chips).to_have_count(1)
    # Files wait with the draft while the owner looks at something else.
    page.locator("#prompt").fill("Check these costs")
    open_view(page, "notebook")
    open_view(page, "chat")
    expect(chips).to_have_count(1)
    expect(page.locator("#prompt")).to_have_value("Check these costs")
    # The upload ends in another message box than the one it started in.
    expect(chips).to_contain_text("Uploading…")
    until(page, slow)
    slow[0].continue_()
    expect(chips).to_contain_text("19 B")
    page.unroute(BUDGET)
    page.screenshot(path=str(OUT / "attached.png"))
    page.get_by_role("button", name="Send", exact=True).click()
    expect(page.locator(".message.user .file-chips")).to_contain_text("budget.csv", timeout=15000)
    expect(page.locator(".message.assistant:not(.writing)")).to_contain_text("Fixture completed", timeout=30000)
    expect(chips).to_have_count(0)
    detail = stack.call("GET", "/api/tasks/" + page.locator(".chat-row [aria-current]").get_attribute("data-task"))
    assert "budget.csv" in str(detail["messages"][0]["uploads"])
    print("PASS files attach, wait with the draft, and reach the bot", flush=True)


def new_bots_appear(stack, page):
    """A bot can come from a chat, a template or another window, so the screens follow without a reload."""
    page.evaluate("location.hash='#/home'")
    expect(page.locator(".home-bots")).to_be_visible()
    crew = page.locator("#bot-list")
    expect(crew).not_to_contain_text("Mira")
    bot = stack.call("POST", "/api/bots", json={"profile": {"name": "Mira", "color": "teal"}})
    expect(crew).to_contain_text("Mira")
    expect(page.locator(".home-bots")).to_contain_text("Mira")
    stack.call("POST", "/api/bots", json={"id": bot["id"], "profile": {**bot["profile"], "name": "Mira Bell"}})
    expect(crew).to_contain_text("Mira Bell")
    print("PASS bots made elsewhere appear in the sidebar and on Home", flush=True)


def manage_chats(stack, page):
    row = page.locator(".chat-row", has=page.locator("[aria-current]"))
    task = row.locator("[data-task]").get_attribute("data-task")

    def choose(name):
        row.hover()
        row.locator("[data-chat-menu]").click()
        page.get_by_role("menuitem", name=name).click()

    choose("Rename")
    dialog = page.get_by_role("dialog")
    dialog.get_by_role("textbox").fill("Train budget")
    dialog.get_by_role("button", name="Save").click()
    expect(page.locator("#task-title")).to_have_text("Train budget")
    expect(row).to_contain_text("Train budget")
    choose("Pin")
    expect(page.locator(".task-list")).to_contain_text("Pinned")
    assert stack.call("GET", "/api/tasks/" + task)["pinned"]
    choose("Archive")
    expect(page.locator(f'.task-list [data-task="{task}"]')).to_have_count(0)
    page.get_by_role("button", name="Archived chats").click()
    expect(page.get_by_role("dialog")).to_contain_text("Train budget")
    page.keyboard.press("Escape")
    print("PASS chats can be renamed, pinned and archived", flush=True)


def jump_by_keyboard(stack, page):
    page.keyboard.press("ControlOrMeta+k")
    search = page.get_by_role("searchbox", name="Search chats")
    search.fill("note")
    expect(page.locator("[data-palette]").first).to_contain_text("Notebook")
    search.press("Enter")
    expect(page.get_by_role("heading", name="Notebook", exact=True)).to_be_visible()
    page.keyboard.press("ControlOrMeta+k")
    search.fill("fores")
    page.screenshot(path=str(OUT / "palette.png"))
    search.press("ArrowDown")
    page.keyboard.press("Enter")
    expect(page.locator(".interface-bar")).to_contain_text("Forest")
    page.locator(".interface-bar").get_by_role("button", name="Undo").click()
    expect(page.locator("#toast")).to_contain_text("Change undone")
    print("PASS search also opens screens and applies themes", flush=True)


def panel_beside_chat(stack, page):
    saved = stack.call(
        "POST",
        "/api/interface",
        json={
            "operation": "save_page",
            "page": {"id": "timer", "title": "Timer", "placement": "panel", "html": "<p id=t>25:00</p>"},
        },
    )
    assert saved["interface"]["pages"]
    page.locator("#new-task").click()
    expect(page.locator(".chat-panels")).to_contain_text("Timer")
    expect(page.frame_locator('.chat-panels iframe').locator("#t")).to_have_text("25:00")
    page.screenshot(path=str(OUT / "panel.png"))
    stack.call("POST", "/api/interface", json={"operation": "remove_page", "id": "timer"})
    expect(page.locator(".chat-panels")).to_have_count(0)
    print("PASS a custom panel sits beside chats and leaves when removed", flush=True)


def desktop_updates(stack, browser):
    page = stack.page(browser, viewport={"width": 1180, "height": 820})
    page.add_init_script(DESKTOP)
    page.goto(stack.urls["control"] + "/#/settings/updates")
    page.reload()
    panel = page.locator("#updates-panel")
    expect(panel).to_contain_text("0.2.0")
    page.screenshot(path=str(OUT / "desktop-updates.png"))
    panel.get_by_label("When there is an update").select_option("automatic")
    assert page.evaluate("shinbotDesktop.updates.get().then(state => state.mode)") == "automatic"
    panel.get_by_role("button", name="Download").click()
    expect(panel.get_by_role("button", name="Restart and install")).to_be_visible()
    assert "install" in page.evaluate("desktopCalls")
    assert not page.problems, page.problems
    page.context.close()
    print("PASS the desktop app's update settings work from Settings", flush=True)


def main():
    with local_stack(OUT) as stack, sync_playwright() as playwright:
        browser = launch_browser(playwright)
        page = stack.page(browser, reduced_motion="reduce")
        try:
            expect(page.locator("#prompt")).to_be_visible(timeout=20000)
            for step in (reply_arrives_live, new_bots_appear, attach_files, manage_chats, jump_by_keyboard, panel_beside_chat):
                step(stack, page)
            desktop_updates(stack, browser)
            assert not page.problems, page.problems
        except Exception:
            for index, open_page in enumerate(page for context in browser.contexts for page in context.pages):
                open_page.screenshot(path=str(OUT / f"failure-{index}.png"))
            raise
        finally:
            browser.close()


if __name__ == "__main__":
    main()
