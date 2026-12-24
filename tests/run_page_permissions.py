"""Custom pages and layouts stay away from the owner's data and decisions, in a real browser."""

from journey import launch_browser, open_view
from local_stack import ROOT, local_stack
from playwright.sync_api import expect, sync_playwright
from run_interface import send, until

OUT = ROOT / "tmp/reference/production/page-permissions"
PAGE = """<p role=status>Starting</p><button id=go>Go to jobs</button><button id=read>Read notes</button><script>
const say=text=>{document.querySelector('p').textContent=text;};
document.querySelector('#go').onclick=()=>shinbot.open('jobs').catch(error=>say(error.message));
document.querySelector('#read').onclick=()=>shinbot.data('notes').then(notes=>say(notes.map(note=>note.body).join()),error=>say(error.message));
focus();shinbot.open('home').then(()=>say('Moved the owner'),()=>shinbot.compose('Hello').then(()=>say('Wrote a draft'),()=>say('Stayed')));
</script>"""


def interface(stack, **payload):
    return stack.call("POST", "/api/interface", json=payload)


def place(stack, placement, html=PAGE):
    interface(stack, operation="save_page", page={"id": "helper", "title": "Helper", "placement": placement, "html": html})


def stayed(page, where):
    """Playwright counts as a user gesture in every frame it looks into, so give the page its time first."""
    frame = page.frame_locator('iframe[data-page="helper"]')
    expect(page.locator('iframe[data-page="helper"]')).to_be_visible(timeout=15000)
    page.mouse.move(700, 300)
    page.wait_for_timeout(2500)
    assert where in page.evaluate("location.hash"), page.evaluate("location.hash")
    expect(frame.get_by_role("status")).to_have_text("Stayed")
    return frame


def moves_only_after_a_click(stack, page, browser):
    task = stack.chat("Hello there")
    stack.settled(task, ("completed",))
    place(stack, "panel")
    page.locator(f'[data-task="{task}"]').click()
    frame = stayed(page, task)
    frame.get_by_role("button", name="Go to jobs").click()
    until(page, "location.hash === '#/jobs'")
    # The same with a keyboard: Tab from the app into the page, then Enter.
    page.locator(f'[data-task="{task}"]').click()
    stayed(page, task)
    page.locator('[data-page-menu="helper"]').focus()
    page.keyboard.press("Tab")
    page.keyboard.press("Enter")
    until(page, "location.hash === '#/jobs'")
    # And with a finger.
    phone = stack.page(browser, viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True)
    place(stack, "page")
    phone.goto(stack.urls["control"] + "/#/page/helper")
    frame = stayed(phone, "page/helper")
    frame.get_by_role("button", name="Go to jobs").tap()
    until(phone, "location.hash === '#/jobs'")
    phone.context.close()
    print("PASS a page changes screen only after a click, key press or tap in it", flush=True)


def reads_only_with_permission(stack, page, browser):
    stack.call("POST", "/api/notes", json={"title": "Diary", "body": "A private thought"})
    task = stack.chat("A chat with a card")
    stack.settled(task, ("completed",))
    for index, placement in enumerate(("home", "page", "panel", "chat")):
        # Another version of the page every time, so an earlier answer never counts.
        html = PAGE + f"<!-- {index} -->"
        place(stack, "page" if placement == "chat" else placement, html)
        if placement == "chat":
            task = stack.chat("Put it in this chat: fixture-helper-here")
            stack.settled(task, ("completed",))
        open_view(page, "jobs")
        if placement in {"panel", "chat"}:
            page.locator(f'[data-task="{task}"]').click()
        else:
            open_view(page, "home" if placement == "home" else "page/helper")
        frame = stayed(page, {"home": "home", "page": "page/helper"}.get(placement, task))
        frame.get_by_role("button", name="Read notes").click()
        ask = page.get_by_role("group", name="Permission for Helper")
        expect(ask).to_contain_text("wants to read your notes")
        page.wait_for_timeout(1500)  # A chat redraws while it is open. The question has to survive that.
        expect(ask).to_be_visible()
        expect(frame.get_by_role("status")).to_have_text("Stayed")
        page.screenshot(path=str(OUT / f"permission-{placement}.png"))
        ask.get_by_role("button", name="Allow", exact=True).click()
        expect(frame.get_by_role("status")).to_have_text("A private thought")
        expect(ask).to_have_count(0)
    # Taken back in another window, it counts in this one too.
    other = stack.page(browser)
    other.goto(stack.urls["control"] + "/#/chat")
    other.locator(f'[data-task="{task}"]').click()
    other.locator('[data-page-menu="helper"]').click()
    other.get_by_role("menuitem", name="Stop reading my data").click()
    expect(other.locator("#toast")).to_contain_text("can no longer read your data")
    other.context.close()
    page.wait_for_timeout(2500)
    frame.get_by_role("button", name="Read notes").click()
    expect(ask).to_be_visible()
    ask.get_by_role("button", name="Allow", exact=True).click()
    expect(ask).to_have_count(0)
    page.locator('[data-page-menu="helper"]').click()
    page.get_by_role("menuitem", name="Stop reading my data").click()
    expect(page.locator("#toast")).to_contain_text("can no longer read your data")
    frame.get_by_role("button", name="Read notes").click()
    ask.get_by_role("button", name="Don’t allow").click()
    expect(frame.get_by_role("status")).to_have_text("The owner did not allow this.")
    print("PASS a page reads notes only after the owner allows that version", flush=True)


def decisions_cannot_be_hidden(stack, page):
    interface(stack, operation="layout", layout={"home": ["composer", "recent"]})
    interface(stack, operation="css", css=".crew{opacity:.5}")
    open_view(page, "jobs")
    crew = "getComputedStyle(document.querySelector('.crew')).opacity"
    until(page, crew + " === '0.5'")
    task = stack.chat("Save a long file: fixture-long-write")
    stack.settled(task, ("waiting",))
    # No card is on this screen, but the mark in the sidebar has to stay as ShinBot drew it.
    until(page, crew + " === '1'")
    open_view(page, "home")
    asking = page.locator('[data-home-section="attention"] .approval')
    expect(asking).to_contain_text("Write the file long-result.txt")
    expect(asking.get_by_role("button", name="Allow once")).to_have_count(0)
    page.screenshot(path=str(OUT / "too-long.png"))
    asking.get_by_role("button", name="Review in chat").click()
    card = page.locator("#messages .approval")
    card.get_by_text("Exact request", exact=True).click()
    expect(card.locator("details")).to_contain_text("THE HIDDEN END")
    card.get_by_role("button", name="Allow once").click()
    assert stack.settled(task, ("completed",))["actions"][0]["status"] == "completed"
    until(page, crew + " === '0.5'")
    print("PASS a layout, a style or a long request cannot hide what waits for a decision", flush=True)


def bots_data_changes_can_be_undone(stack, page):
    place(stack, "page", "<p role=status></p><script>const draw=async()=>{document.querySelector('p').textContent=await shinbot.storage.get('list')||'';};shinbot.on('data',draw);draw();</script>")
    interface(stack, operation="set_data", id="helper", key="list", value="Mine")
    open_view(page, "page/helper")
    status = page.frame_locator('iframe[data-page="helper"]').get_by_role("status")
    expect(status).to_have_text("Mine")
    page.locator("#new-task").click()
    send(page, "Feed the page: fixture-page-data")
    expect(page.locator("#messages .message.assistant").last).to_contain_text("updated the list", timeout=60000)
    open_view(page, "page/helper")
    expect(status).to_have_text("From a bot")
    page.locator('.custom-head [data-page-menu="helper"]').click()
    page.get_by_role("menuitem", name="Put back data a bot changed").click()
    expect(status).to_have_text("Mine")
    print("PASS data that a bot overwrote comes back", flush=True)


def main():
    with local_stack(OUT) as stack, sync_playwright() as playwright:
        browser = launch_browser(playwright)
        page = stack.page(browser)
        page.emulate_media(reduced_motion="reduce")
        try:
            expect(page.locator("#prompt")).to_be_visible(timeout=20000)
            moves_only_after_a_click(stack, page, browser)
            reads_only_with_permission(stack, page, browser)
            decisions_cannot_be_hidden(stack, page)
            bots_data_changes_can_be_undone(stack, page)
            assert not page.problems, page.problems
        except Exception:
            page.screenshot(path=str(OUT / "failure.png"))
            print(page.problems, flush=True)
            raise
        finally:
            browser.close()


if __name__ == "__main__":
    main()
