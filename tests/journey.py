"""What every browser journey shares: which browser to start, and how a person moves between screens."""

import os

from playwright.sync_api import TimeoutError as PlaywrightTimeout
from playwright.sync_api import expect


def launch_browser(playwright, **options):
    """Playwright's own Chromium, or the installed one SHINBOT_TEST_BROWSER names, such as msedge."""
    if channel := os.getenv("SHINBOT_TEST_BROWSER"):
        options.setdefault("channel", channel)
    return playwright.chromium.launch(**options)


def open_view(page, view):
    """Open a screen from the sidebar. New chat is a button of its own, and some screens sit under Tools."""
    if view == "chat":
        page.locator("#new-task").click()
        return
    target = page.locator(f'.sidebar [data-view="{view}"]')
    expect(target).to_be_attached()
    for _ in range(5):
        # The group opens and closes with the current screen, so look again if it just moved.
        if not target.is_visible():
            page.locator("[data-view-group]").click()
        try:
            target.click(timeout=3000)
            return
        except PlaywrightTimeout:
            continue
    raise AssertionError(f"Could not open {view}")


def refresh_chat(page):
    """Have the open chat ask for its latest state, as it does when a person returns to the window."""
    page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
