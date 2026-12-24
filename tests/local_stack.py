"""Every ShinBot service on localhost with a deterministic model, for browser journeys that need no Docker.

It enables the development Computer runner in a temporary workspace. It never loads the owner's
credentials or data, and it does not test container isolation.
"""

import os
import secrets
import socket
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[1]
APPS = {
    "control": "shinbot.app:create_app",
    "computer": "shinbot.services.computer:app",
    "browser": "shinbot.services.browser:app",
    "fixture": "fixture_model:app",
}


def free_port():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def wait(check, what, timeout=60):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        try:
            result = check()
            if result:
                return result
        except (httpx.HTTPError, OSError):
            pass
        time.sleep(0.1)
    raise AssertionError("Timed out waiting for " + what)


class Stack:
    def __init__(self, urls, client, token, password):
        self.urls, self.client, self.token, self.password = urls, client, token, password

    def call(self, method, path, **kwargs):
        response = self.client.request(method, path, **kwargs)
        response.raise_for_status()
        return response.json()

    def chat(self, content, **options):
        body = {"content": content, "request_id": secrets.token_hex(8), **options}
        return self.call("POST", "/api/tasks", json=body)["id"]

    def settled(self, task, states=("completed", "waiting", "failed")):
        def check():
            detail = self.call("GET", "/api/tasks/" + task)
            return detail if detail["status"] in states else None

        return wait(check, "chat " + task)

    def page(self, browser, **options):
        """A signed-in page. Reading .problems tells whether the app threw anything."""
        context = browser.new_context(**{"viewport": {"width": 1360, "height": 860}, **options})
        context.add_cookies([{"name": "shinbot_session", "value": self.token, "url": self.urls["control"]}])
        page = context.new_page()
        page.problems = []
        page.on("pageerror", lambda error: page.problems.append(str(error)))
        page.on(
            "console",
            lambda message: page.problems.append(message.text)
            if message.type == "error" and "Content Security Policy" in message.text
            else None,
        )
        page.goto(self.urls["control"])
        return page


@contextmanager
def local_stack(output, environment=None):
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="shinbot-stack-", ignore_cleanup_errors=True) as temporary:
        data = Path(temporary)
        ports = {name: free_port() for name in ("control", "runtime", "computer", "browser", "fixture")}
        urls = {name: f"http://127.0.0.1:{value}" for name, value in ports.items()}
        tokens = {name: secrets.token_urlsafe(32) for name in ("runtime", "computer", "browser")}
        private = ("SHINBOT_", "OPENAI_", "ANTHROPIC_", "SERPAPI_")
        env = {key: value for key, value in os.environ.items() if not key.startswith(private)}
        env.update(
            SHINBOT_DATA=str(data / "control"),
            SHINBOT_RUNTIME_DATA=str(data / "runtime"),
            SHINBOT_BROWSER_DATA=str(data / "browser"),
            SHINBOT_EXECUTOR_DATA=str(data / "computer"),
            SHINBOT_WORKSPACE=str(data / "workspace"),
            SHINBOT_HEADLESS="1",
            SHINBOT_DEV_EXECUTION="1",
            SHINBOT_CHILD_PATH=os.path.dirname(sys.executable) + os.pathsep + os.environ["PATH"],
            SHINBOT_SKILLS_CLI=str(ROOT / "computer/node_modules/skills/bin/cli.mjs"),
            SHINBOT_ORIGIN=urls["control"],
            SHINBOT_CONTROL_URL=urls["control"],
            SHINBOT_RUNTIME_URL=urls["runtime"],
            SHINBOT_COMPUTER_URL=urls["computer"],
            SHINBOT_BROWSER_URL=urls["browser"],
            SHINBOT_FIXTURE_URL=urls["fixture"] + "/v1",
            SHINBOT_FIXTURE_ORIGIN=urls["fixture"],
            SHINBOT_BROWSER_TRUSTED_HOSTS=urls["fixture"].removeprefix("http://"),
            SHINBOT_SERVICE_TOKEN=tokens["runtime"],
            SHINBOT_COMPUTER_TOKEN=tokens["computer"],
            SHINBOT_BROWSER_TOKEN=tokens["browser"],
            PYTHONDONTWRITEBYTECODE="1",
            **(environment or {}),
        )
        processes, logs = {}, []
        try:
            for name, port in ports.items():
                child = env.copy()
                if name == "runtime":
                    child.update(PORT=str(port), HOST="127.0.0.1")
                    command = ["node", str(ROOT / "runtime/dist/server.js")]
                else:
                    command = [sys.executable, "-m", "uvicorn", APPS[name], "--host", "127.0.0.1"]
                    command += ["--port", str(port), "--no-access-log"]
                    command += ["--factory"] if name == "control" else []
                    command += ["--app-dir", str(ROOT / "tests")] if name == "fixture" else []
                    if name in tokens:
                        child["SHINBOT_EXECUTOR_TOKEN"] = tokens[name]
                logs.append((output / f"{name}.log").open("w", encoding="utf-8"))
                processes[name] = subprocess.Popen(
                    command, env=child, cwd=ROOT, stdin=subprocess.DEVNULL, stdout=logs[-1], stderr=logs[-1]
                )
            client = httpx.Client(base_url=urls["control"], timeout=30)
            wait(lambda: client.get("/health").status_code == 200, "the gateway")
            password = secrets.token_urlsafe(24)
            setup = (data / "control/bootstrap-token").read_text().strip()
            signed_in = client.post(
                "/auth/login", json={"bootstrap": setup, "password": password, "cli": True}
            )
            signed_in.raise_for_status()
            client.headers["Authorization"] = "Bearer " + signed_in.json()["token"]
            stack = Stack(urls, client, signed_in.json()["token"], password)
            wait(lambda: stack.call("GET", "/api/status")["runtime_ready"], "the runtime")
            settings = stack.call("GET", "/api/settings")
            stack.call(
                "PUT", "/api/settings", json={**settings, "provider": "custom-fixture", "model": "fixture"}
            )
            yield stack
        finally:
            for process in processes.values():
                if process.poll() is None:
                    process.terminate()
            for process in processes.values():
                try:
                    process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=10)
            for log in logs:
                log.close()
