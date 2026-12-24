"""Redesign ShinBot from chat, commands and Settings in a real browser, and undo it again."""


from journey import launch_browser, open_view
from local_stack import ROOT, local_stack, wait
from playwright.sync_api import expect, sync_playwright

OUT = ROOT / "tmp/reference/production/interface"
PAPER = "getComputedStyle(document.documentElement).getPropertyValue('--paper').trim()"


def until(page, condition):
    """Polled from here, because the app's policy blocks the evaluation Playwright polls with."""
    wait(lambda: page.evaluate(condition), condition, timeout=15)


def send(page, text):
    page.locator("#prompt").fill(text)
    page.locator("#prompt").press("Enter")


def commands(stack, page):
    """Exact commands run at once; the list completes them; nothing is sent to the model."""
    before = page.evaluate(PAPER)
    page.locator("#prompt").fill("/th")
    expect(page.locator("#command-menu [role=option]")).to_have_count(1)
    page.locator("#prompt").press("Tab")
    expect(page.locator("#prompt")).to_have_value("/theme ")
    page.locator("#prompt").press_sequentially("oce")
    page.locator("#prompt").press("Enter")
    expect(page.locator(".interface-bar")).to_contain_text("Ocean")
    until(page, f"{PAPER} !== '{before}'")
    # The desktop title bar and phone browsers take their colour from here.
    until(page, f"document.querySelector('meta[name=theme-color]').content === {PAPER}")
    assert stack.call("GET", "/api/tasks") == []
    page.locator(".interface-bar").get_by_role("button", name="Undo").click()
    until(page, f"{PAPER} === '{before}'")
    send(page, "/bot nobody")
    expect(page.locator("#toast")).to_contain_text("No bot is called")
    page.locator("#toast button").click()
    page.locator("#prompt").fill("")
    print("PASS commands complete, apply a theme, and undo it", flush=True)


def redesign_in_chat(stack, page):
    """A bot restyles the app and adds a page. The open window follows without a reload."""
    page.evaluate("window.sameWindow=true")
    before = page.evaluate(PAPER)
    send(page, "Make it greener and add a habit tracker: fixture-interface")
    expect(page.locator("#messages .message.assistant").last).to_contain_text("Forest theme", timeout=60000)
    expect(page.locator(".interface-bar")).to_be_visible()
    until(page, f"{PAPER} !== '{before}'")
    expect(page.locator(".steps > summary")).to_contain_text("Worked through 3 steps")
    assert page.evaluate("window.sameWindow")
    open_view(page, "home")
    card = page.locator('[data-custom-page="habits"]')
    expect(card.locator("figcaption")).to_contain_text("Made in ShinBot")
    frame = page.frame_locator('iframe[data-page="habits"]')
    expect(frame.locator("li")).to_have_text(["Read 20 pages"])
    frame.locator("input").fill("Walk outside")
    frame.get_by_role("button", name="Add").click()
    expect(frame.locator("li")).to_have_count(2)
    # The page is a stranger to the app: no session, no parent document, no network.
    inside = page.frames[-1]
    assert inside.evaluate("()=>{try{return document.cookie+''}catch(error){return 'blocked'}}") == "blocked"
    assert inside.evaluate("()=>{try{return parent.document.title}catch(error){return 'blocked'}}") == "blocked"
    assert (
        inside.evaluate("url=>fetch(url).then(()=>'open',()=>'blocked')", stack.urls["control"] + "/health")
        == "blocked"
    )
    # The browser reports that refusal as a policy message. Any other one is a fault.
    assert page.problems and all("/health" in problem for problem in page.problems), page.problems
    page.problems.clear()
    stack.call(
        "POST",
        "/api/interface",
        json={"operation": "set_data", "id": "habits", "key": "items", "value": ["Fed by a job"]},
    )
    expect(frame.locator("li")).to_have_text(["Fed by a job"])
    card.get_by_role("button", name="Options for Habits").click()
    page.get_by_role("menuitem", name="Show as its own page").click()
    open_view(page, "page/habits")
    expect(page.get_by_role("heading", name="Habits", exact=True)).to_be_visible()
    expect(frame.locator("li")).to_have_text(["Fed by a job"])
    page.screenshot(path=str(OUT / "custom-page.png"))
    print("PASS a chat restyles the app and adds a sandboxed page that keeps its data", flush=True)


def card_in_one_chat(stack, page):
    """A small tool can sit in the conversation that asked for it, and only there."""
    page.locator("#new-task").click()
    send(page, "Split this bill: fixture-chat-card")
    expect(page.locator("#messages .message.assistant").last).to_contain_text("Enter the bill", timeout=60000)
    card = page.locator('#messages [data-custom-page="split"]')
    expect(card.locator("figcaption")).to_contain_text("Made in ShinBot")
    frame = page.frame_locator('iframe[data-page="split"]')
    frame.get_by_label("Bill").fill("120")
    frame.get_by_role("button", name="Split by 3").click()
    expect(frame.get_by_role("status")).to_have_text("40 each")
    page.screenshot(path=str(OUT / "card-in-chat.png"))
    other = next(task for task in stack.call("GET", "/api/tasks") if "habit tracker" in task["title"])
    page.locator(f'[data-task="{other["id"]}"]').click()
    expect(page.locator("#messages")).to_contain_text("Forest theme")
    expect(card).to_have_count(0)
    print("PASS a small tool sits in the chat that asked for it", flush=True)


def decisions_stay_readable(stack, page):
    """Custom CSS pauses while the owner decides, so it can never hide or relabel a request."""
    stack.call("POST", "/api/interface", json={"operation": "css", "css": ".approval{opacity:0}.crew{opacity:.5}"})
    crew = "getComputedStyle(document.querySelector('.crew')).opacity"
    until(page, crew + " === '0.5'")
    task = stack.chat("Save this: fixture-write")
    stack.settled(task, ("waiting",))
    page.locator(f'[data-task="{task}"]').click()
    approval = page.locator("#messages .approval")
    expect(approval).to_contain_text("Write the file fixture-result.txt")
    until(page, "getComputedStyle(document.querySelector('.approval')).opacity === '1'")
    open_view(page, "home")
    expect(page.locator('[data-home-section="attention"] .approval')).to_be_visible()
    page.locator('[data-home-section="attention"]').get_by_role("button", name="Allow once").click()
    assert stack.settled(task, ("completed",))["actions"][0]["status"] == "completed"
    expect(page.locator('[data-home-section="attention"]')).to_be_hidden()
    until(page, crew + " === '0.5'")
    print("PASS custom CSS never touches a pending decision", flush=True)


def settings_and_recovery(stack, page):
    open_view(page, "settings")
    page.get_by_role("tab", name="Appearance").click()
    page.locator('.preset-option:has(input[value="terminal"])').click()
    expect(page.locator("html")).to_have_attribute("data-theme", "dark")
    page.get_by_label("Sidebar").select_option("right")
    until(page, 
        "document.querySelector('.sidebar').getBoundingClientRect().left > document.querySelector('.main').getBoundingClientRect().left"
    )
    expect(page.locator(".revisions li").first).to_contain_text("Current")
    page.screenshot(path=str(OUT / "terminal.png"))
    page.get_by_role("button", name="Reset everything").click()
    page.get_by_role("alertdialog").get_by_role("button", name="Reset", exact=True).click()
    expect(page.locator('input[value="shinbot"]')).to_be_checked()
    expect(page.locator('.nav [data-view="page/habits"]')).to_have_count(0)
    page.get_by_role("button", name="Undo", exact=True).first.click()
    expect(page.locator('.nav [data-view="page/habits"]')).to_have_count(1)
    page.goto(stack.urls["control"] + "/?extensions=off#/home")
    expect(page.get_by_role("heading", level=1)).to_be_visible()
    expect(page.locator('.nav [data-view="page/habits"]')).to_have_count(0)
    assert page.evaluate(PAPER) in {"#f5f6f8", "#0a1020"}
    print("PASS presets, layout, history, reset and recovery without extensions", flush=True)


def main():
    with local_stack(OUT) as stack, sync_playwright() as playwright:
        browser = launch_browser(playwright)
        page = stack.page(browser)
        page.emulate_media(reduced_motion="reduce")
        try:
            expect(page.locator("#prompt")).to_be_visible(timeout=20000)
            steps = (commands, redesign_in_chat, card_in_one_chat, decisions_stay_readable, settings_and_recovery)
            for step in steps:
                step(stack, page)
            assert not page.problems, page.problems
        except Exception:
            page.screenshot(path=str(OUT / "failure.png"))
            print(page.problems, flush=True)
            raise
        finally:
            browser.close()


if __name__ == "__main__":
    main()
