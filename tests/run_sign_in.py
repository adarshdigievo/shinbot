"""Signing in to a model provider from the first-run dialog, with a pretend provider."""

from journey import launch_browser
from local_stack import ROOT, local_stack
from playwright.sync_api import expect, sync_playwright

OUT = ROOT / "tmp/reference/production/sign-in"


class Provider:
    """Answers for the provider list and the sign-in, which completes on the third look at its progress."""

    def __init__(self, page):
        self.status, self.looks = "idle", 0
        self.models = [{"id": f"m{number}", "name": f"Model {number}", "thinkingLevels": ["off"]} for number in range(30)]
        page.route("**/api/providers", lambda route: route.fulfill(json=[{
            "id": "openai", "name": "OpenAI", "configured": self.status == "complete", "oauth": True, "models": self.models,
        }]))
        page.route("**/api/login", self.login)

    def login(self, route):
        if route.request.method == "POST":
            self.status = "pending"
        elif self.status == "pending":
            self.looks += 1
            if self.looks == 3:
                self.status = "complete"
        events = [{"type": "auth_url", "url": "https://example.com/sign-in"}] if self.status == "pending" else []
        route.fulfill(json={"id": "one", "provider": "openai", "status": self.status, "events": events})


def begin(stack, browser):
    stack.call("PUT", "/api/settings", json={**stack.call("GET", "/api/settings"), "provider": "", "model": ""})
    page = stack.page(browser)
    provider = Provider(page)
    page.goto(stack.urls["control"] + "/#/home")
    page.get_by_role("button", name="Choose a model").click()
    dialog = page.get_by_role("dialog", name="Connect your model", exact=True)
    expect(dialog).to_be_visible()
    return page, provider, dialog


def sign_in(page):
    page.get_by_role("button", name="Continue with ChatGPT").click()
    expect(page.get_by_role("dialog", name="Connect ChatGPT", exact=True)).to_be_visible()
    expect(page.get_by_role("dialog", name="Connect ChatGPT", exact=True)).to_have_count(0, timeout=10000)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    with local_stack(OUT) as stack, sync_playwright() as playwright:
        browser = launch_browser(playwright)

        page, _, dialog = begin(stack, browser)
        page.evaluate("document.querySelector('dialog').dataset.first='yes'")
        sign_in(page)
        expect(dialog.get_by_role("status")).to_have_text("Signed in to OpenAI. Now choose a model.")
        assert page.evaluate("document.querySelector('dialog[open]').dataset.first") == "yes", "The dialog was replaced"
        expect(dialog.locator("#first-model-id")).to_be_focused()
        expect(dialog.get_by_role("button", name="Continue with ChatGPT")).to_have_count(0)
        page.screenshot(path=str(OUT / "signed-in.png"))
        dialog.locator("#first-model-id").select_option("m7")
        dialog.get_by_role("button", name="Use this model").click()
        expect(dialog).to_have_count(0)
        expect(page.locator("#toast")).to_contain_text("Your bots now use Model 7.")
        assert stack.call("GET", "/api/settings")["model"] == "m7"
        page.context.close()
        print("PASS a sign-in says that it worked and asks for the model that is still missing", flush=True)

        page, _, dialog = begin(stack, browser)
        dialog.locator("#first-model-id").select_option("m3")
        sign_in(page)
        expect(dialog).to_have_count(0)
        expect(page.locator("#toast")).to_contain_text("Your bots now use Model 3.")
        assert stack.call("GET", "/api/settings")["model"] == "m3"
        page.context.close()
        print("PASS a model chosen before the sign-in is saved after it", flush=True)

        page, _, dialog = begin(stack, browser)
        page.route("**/api/settings", lambda route: route.fulfill(status=503, json={"detail": "Settings are locked."})
                   if route.request.method == "PUT" else route.fallback())
        dialog.locator("#first-model-id").select_option("m3")
        sign_in(page)
        expect(dialog.get_by_role("alert")).to_have_text("Settings are locked.")
        expect(dialog.get_by_role("status")).to_have_text("OpenAI is connected.")
        page.unroute("**/api/settings")
        dialog.get_by_role("button", name="Use this model").click()
        expect(dialog).to_have_count(0)
        page.context.close()
        print("PASS a model that could not be saved after the sign-in says why and can be saved again", flush=True)
        browser.close()


if __name__ == "__main__":
    main()
