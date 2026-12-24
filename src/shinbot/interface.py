"""The owner's interface, changed by chat: theme, layout, styles and small sandboxed pages.

Every change can be undone, so none of them needs an approval, except page code in Ask mode. That is
only safe because nothing here can act for the owner: colours and layout are validated values, custom
CSS cannot load or spell out anything, and page code runs in a sandbox without the owner's account.

That sandbox stops requests, images and scripts from elsewhere, but no browser lets a page's policy
switch off WebRTC or DNS lookups for links. The desktop app closes both (desktop/src/network.js); a
browser does not. So a page counts as able to send out whatever it can read, and the owner's notes,
chats, jobs and bots stay closed to it until the owner allows that version of the page.
"""

import hashlib
import json
import re
import time

from .db import packed
from .errors import Conflict, NotAllowed, NotFound

VIEWS = ("home", "jobs", "notebook", "bots", "computer", "board", "projects", "calendar", "plugins")
HOME = ("composer", "attention", "running", "pages", "upcoming", "recent", "bots")
PLACEMENTS = ("page", "home", "panel", "chat")
FONTS = {
    "default": '"Figtree",-apple-system,"Segoe UI",system-ui,sans-serif',
    "system": 'system-ui,-apple-system,"Segoe UI",sans-serif',
    "serif": '"Iowan Old Style","Palatino Linotype",Palatino,Georgia,serif',
    "mono": 'ui-monospace,"SF Mono","Cascadia Code",Consolas,monospace',
    "rounded": 'ui-rounded,"SF Pro Rounded","Nunito","Varela Round","Segoe UI",sans-serif',
}
CHAT_WIDTHS = {"narrow": "640px", "normal": "760px", "wide": "980px", "full": "100%"}
DENSITIES = {"compact": "0.8", "comfortable": "1", "spacious": "1.2"}
COLORS = ("background", "surface", "sidebar", "text", "border", "accent", "button")
KEEP_REVISIONS = 200
PAGE_BYTES = 300_000
VALUE_BYTES = 200_000
STORAGE_BYTES = 2_000_000
DEFAULT = {"theme": {}, "layout": {}, "css": "", "pages": []}
SHARED = ("tasks", "jobs", "notes", "bots")


def palette(background, surface, sidebar, text, border, accent, button):
    return dict(zip(COLORS, (background, surface, sidebar, text, border, accent, button), strict=True))


PRESETS = {
    "shinbot": {"name": "ShinBot", "description": "Paper white and navy, the default"},
    "graphite": {
        "name": "Graphite",
        "description": "Quiet greys with one orange accent",
        "light": palette("#f4f4f2", "#ffffff", "#ebebe8", "#1d1d1b", "#dcdcd6", "#b8470f", "#262624"),
        "dark": palette("#161615", "#1f1f1d", "#121211", "#ecebe6", "#34342f", "#ff9a5c", "#ecebe6"),
    },
    "nord": {
        "name": "Nord",
        "description": "Cool slate and frost",
        "light": palette("#eceff4", "#ffffff", "#e5e9f0", "#2e3440", "#d3dae6", "#3b6a93", "#3b5472"),
        "dark": palette("#2e3440", "#3b4252", "#292e39", "#eceff4", "#4c566a", "#8fcee0", "#88c0d0"),
    },
    "catppuccin": {
        "name": "Catppuccin",
        "description": "Soft pastels with violet",
        "light": palette("#eff1f5", "#ffffff", "#e6e9ef", "#4c4f69", "#d5d9e3", "#782ac5", "#782ac5"),
        "dark": palette("#1e1e2e", "#27273a", "#181825", "#cdd6f4", "#3a3c4e", "#cba6f7", "#cba6f7"),
    },
    "forest": {
        "name": "Forest",
        "description": "Moss, bark and cream",
        "light": palette("#f3f4ec", "#fdfdf8", "#e8ebdd", "#1f2a1e", "#d5dac6", "#2f6b3a", "#28492c"),
        "dark": palette("#121a14", "#1a251d", "#0e150f", "#e3ecdd", "#2d3b30", "#8fd19e", "#b9d8a8"),
    },
    "ocean": {
        "name": "Ocean",
        "description": "Deep teal and sea glass",
        "light": palette("#edf5f6", "#ffffff", "#dfecef", "#0c2a33", "#c8dde1", "#00697a", "#0b4a57"),
        "dark": palette("#07191f", "#0e252d", "#051319", "#dff1f3", "#1e3d47", "#5fd4dd", "#7fdde3"),
    },
    "rose": {
        "name": "Rosé",
        "description": "Blush, plum and a little ink",
        "light": palette("#fbf3f3", "#fffdfd", "#f5e7e8", "#3b1f2b", "#ead3d6", "#b0305c", "#5a2440"),
        "dark": palette("#1c1218", "#281a22", "#160d13", "#f6e3e8", "#432d38", "#ff9bb8", "#ffb3c8"),
    },
    "sunset": {
        "name": "Sunset",
        "description": "Apricot light, aubergine dark",
        "light": palette("#fff5ec", "#fffdfa", "#fde9d9", "#3a1d2e", "#f1d8c4", "#b8390e", "#7a2948"),
        "dark": palette("#1f1026", "#2b1834", "#180b1e", "#ffe9dc", "#46294f", "#ffb07c", "#ff9d6e"),
    },
    "sepia": {
        "name": "Sepia",
        "description": "Warm paper and serif type",
        "font": "serif",
        "light": palette("#f4ecd8", "#fbf6e9", "#ece1c6", "#3d3223", "#dccfae", "#8a4b12", "#4d3c25"),
        "dark": palette("#211b13", "#2b241a", "#1a150e", "#efe3cb", "#443929", "#e3b06a", "#e6cfa0"),
    },
    "terminal": {
        "name": "Terminal",
        "description": "Green phosphor, square corners, monospace",
        "font": "mono",
        "radius": 0,
        "density": "compact",
        "mode": "dark",
        "dark": palette("#050805", "#0a100a", "#030503", "#9dffa8", "#1f3a22", "#4cff6a", "#4cff6a"),
    },
    "contrast": {
        "name": "High contrast",
        "description": "Pure black and white with strong borders",
        "light": palette("#ffffff", "#ffffff", "#ffffff", "#000000", "#6b6b6b", "#0033cc", "#000000"),
        "dark": palette("#000000", "#000000", "#000000", "#ffffff", "#9a9a9a", "#7ab8ff", "#ffffff"),
    },
}


def luminance(color):
    channels = [int(color[i : i + 2], 16) / 255 for i in (1, 3, 5)]
    linear = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in channels]
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]


def contrast(one, two):
    light, dark = sorted((luminance(one), luminance(two)), reverse=True)
    return (light + 0.05) / (dark + 0.05)


def mix(one, two, amount):
    """`amount` of the first colour over the second."""
    pairs = [(int(one[i : i + 2], 16), int(two[i : i + 2], 16)) for i in (1, 3, 5)]
    return "#" + "".join(f"{round(a * amount + b * (1 - amount)):02x}" for a, b in pairs)


def readable(ink, *grounds, start=0.6, ratio=4.6):
    """The faintest version of `ink` that still reads on every ground."""
    amount = start
    while amount < 1 and any(contrast(mix(ink, grounds[0], amount), g) < ratio for g in grounds):
        amount += 0.04
    return mix(ink, grounds[0], min(amount, 1))


def valid_palette(mode, colors):
    if not isinstance(colors, dict) or set(colors) - set(COLORS):
        raise ValueError(f"The {mode} palette takes these colours: {', '.join(COLORS)}.")
    for name, value in colors.items():
        if not isinstance(value, str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", value):
            raise ValueError(f"Write {mode}.{name} as a six-digit hex colour such as #1a2b3c.")
    missing = [name for name in ("background", "text", "accent") if name not in colors]
    if missing:
        raise ValueError(f"The {mode} palette also needs {', '.join(missing)}.")
    colors = {name: value.lower() for name, value in colors.items()}
    dark = luminance(colors["background"]) < luminance(colors["text"])
    colors.setdefault("surface", mix("#ffffff", colors["background"], 0.06 if dark else 0.7))
    colors.setdefault("sidebar", mix(colors["text"], colors["background"], 0.03))
    colors.setdefault("border", mix(colors["text"], colors["background"], 0.16))
    colors.setdefault("button", colors["accent"])
    for ground in ("background", "surface", "sidebar"):
        ratio = contrast(colors["text"], colors[ground])
        if ratio < 4.5:
            raise ValueError(
                f"{mode}.text on {mode}.{ground} has a contrast of {ratio:.1f}. It needs at least 4.5 to be readable."
            )
        ratio = contrast(colors["accent"], colors[ground])
        if ratio < 3:
            raise ValueError(
                f"{mode}.accent on {mode}.{ground} has a contrast of {ratio:.1f}. Links need at least 3."
            )
    return {name: colors[name] for name in COLORS}


def variables(colors):
    ink, paper, surface, accent = (colors[k] for k in ("text", "background", "surface", "accent"))
    button = colors["button"]
    on_button = max(("#ffffff", "#0b0b0b"), key=lambda c: contrast(c, button))
    muted = readable(ink, surface, paper, colors["sidebar"])
    return {
        "paper": paper,
        "surface": surface,
        "sidebar": colors["sidebar"],
        "ink": ink,
        "line": colors["border"],
        "accent": accent,
        "primary": button,
        "primary-hover": mix(button, ink if button != ink else accent, 0.86),
        "on-primary": on_button,
        "muted": muted,
        "secondary": readable(ink, surface, paper, start=0.78),
        "selected": mix(accent, surface, 0.14),
        "selected-ink": readable(accent, mix(accent, surface, 0.14), start=0.9)
        if contrast(accent, mix(accent, surface, 0.14)) >= 4.5
        else ink,
        "focus": accent,
        "brand": accent,
    }


def check_css(css):
    """Custom CSS restyles the page. It may not fetch, embed text or redefine how letters look."""
    if not isinstance(css, str) or len(css.encode()) > 40_000:
        raise ValueError("Custom CSS must be text of up to 40 KB.")
    # Browsers end a line at each of these, so the checks below have to as well.
    css = re.sub(r"\r\n?|\f|\x00", "\n", css)
    css = re.sub(r"/\*.*?\*/", " ", css, flags=re.S)
    if "/*" in css or "\\" in css or "<" in css:
        raise ValueError("Close every comment, and leave out backslashes and < characters.")
    if re.search(r"@(import|font-face|charset|namespace|layer|property|document|counter-style)\b", css, re.I):
        raise ValueError("Use plain rules with @media, @supports, @container or @keyframes.")
    if re.search(r"(url|image-set|image|src|element|attr|expression)\s*\(", css, re.I):
        raise ValueError(
            "Custom CSS cannot load files. Use colours and gradients, or draw it on a custom page."
        )
    for value in re.findall(r"(?<![\w-])content\s*:\s*([^;}]*)", css, re.I):
        if value.replace("!important", "").strip().lower() not in {'""', "''", "none", "normal"}:
            raise ValueError('Text cannot come from CSS. Use content:"" for shapes only.')
    # List markers, quotes and ellipses can show a string too. Names of fonts and grid areas cannot.
    bare, end = "", 0
    for string in re.finditer(r"\"[^\"\n]*\"|'[^'\n]*'", css):
        bare, end = bare + css[end : string.start()], string.end()
        declaration = re.split(r"[;{}]", bare)[-1]
        if len(string[0]) > 2 and not re.search(
            r"\[\s*[\w|-]+\s*[~|^$*]?=\s*$|^\s*(font(-family)?|grid(-template(-areas)?)?)\s*:", declaration, re.I
        ):
            raise ValueError("Text cannot come from CSS. Quotes are for font names, grid areas and attributes.")
    depth = 0
    for character in re.sub(r"\"[^\"\n]*\"|'[^'\n]*'", "", css):
        depth += {"{": 1, "}": -1}.get(character, 0)
        if depth < 0:
            break
    if depth:
        raise ValueError("The braces in this CSS do not match.")
    return css.strip()


def replace_text(html, edits):
    for edit in edits:
        old, new = (edit.get("old"), edit.get("new")) if isinstance(edit, dict) else (None, None)
        if not isinstance(old, str) or not old or not isinstance(new, str):
            raise ValueError("Each edit needs old and new text.")
        if html.count(old) != 1:
            raise ValueError(
                f"An edit's old text appears {html.count(old)} times in the page. It must appear exactly once: {old[:80]!r}"
            )
        html = html.replace(old, new)
    return html


class Interface:
    def __init__(self, db):
        self.db = db

    # Reading

    def head(self):
        return self.db.setting("interface-head", 0)

    def state(self, revision=None):
        row = self.db.one("SELECT state FROM interface_revisions WHERE id=?", (revision or self.head(),))
        return {**DEFAULT, **(json.loads(row["state"]) if row else {})}

    def snapshot(self):
        state = self.state()
        row = self.db.one("SELECT parent FROM interface_revisions WHERE id=?", (self.head(),))
        return {
            **state,
            "revision": self.head(),
            "undo": bool(row),
            "redo": bool(self.next_revision()),
            "access": self.db.setting("interface-access", {}),
            "replaced": sorted({row["page"] for row in self.replaced()}),
            "presets": [
                {
                    "id": key,
                    "name": value["name"],
                    "description": value["description"],
                    **{mode: value[mode] for mode in ("light", "dark") if mode in value},
                }
                for key, value in PRESETS.items()
            ],
        }

    def describe(self):
        """What a bot needs before changing anything."""
        state = self.state()
        return {
            "revision": self.head(),
            "theme": state["theme"],
            "layout": state["layout"],
            "css": state["css"],
            "pages": state["pages"],
            "choices": {
                "presets": {key: value["description"] for key, value in PRESETS.items()},
                "colours": COLORS,
                "fonts": list(FONTS),
                "density": list(DENSITIES),
                "chat_width": list(CHAT_WIDTHS),
                "navigation": VIEWS,
                "home_sections": HOME,
                "page_placements": PLACEMENTS,
            },
        }

    def history(self, limit=50):
        return {
            "current": self.head(),
            "revisions": self.db.all(
                "SELECT r.id,r.parent,r.summary,r.task_id,r.created,t.title AS chat_title "
                "FROM interface_revisions r LEFT JOIN tasks t ON t.id=r.task_id ORDER BY r.id DESC LIMIT ?",
                (limit,),
            ),
        }

    def theme_css(self):
        """Validated values only, so this sheet stays on while the owner decides about an action."""
        state = self.state()
        theme, layout = state["theme"], state["layout"]
        rules = []
        for mode in ("light", "dark"):
            if theme.get(mode):
                body = "".join(f"--{k}:{v};" for k, v in variables(theme[mode]).items())
                rules.append(f':root:root[data-theme="{mode}"]{{{body}}}')
        root = {}
        if "font" in theme:
            root["font"] = FONTS[theme["font"]]
        if "radius" in theme:
            root["radius"] = f"{theme['radius']}px"
        if "density" in theme:
            root["space"] = DENSITIES[theme["density"]]
        if "text_size" in theme:
            root["text-read"] = f"{theme['text_size']}px"
        if "chat_width" in layout:
            root["chat-width"] = CHAT_WIDTHS[layout["chat_width"]]
        if "sidebar_width" in layout:
            root["sidebar-width"] = f"{layout['sidebar_width']}px"
        if root:
            rules.append(":root:root{" + "".join(f"--{k}:{v};" for k, v in root.items()) + "}")
        return "\n".join(rules)

    def custom_css(self):
        return self.state()["css"]

    def page(self, page_id):
        page = next((p for p in self.state()["pages"] if p["id"] == page_id), None)
        if not page:
            raise NotFound("This page is not part of the current interface.")
        row = self.db.one("SELECT content FROM interface_files WHERE digest=?", (page["digest"],))
        return page, row["content"]

    # Changing

    def commit(self, change, summary, task_id=None):
        with self.db.transaction() as sql:
            head = sql.execute("SELECT value FROM settings WHERE key='interface-head'").fetchone()
            head = json.loads(head["value"]) if head else 0
            row = sql.execute("SELECT state FROM interface_revisions WHERE id=?", (head,)).fetchone()
            state = {**DEFAULT, **(json.loads(row["state"]) if row else {})}
            state = json.loads(packed(state))
            summary = change(state, sql) or summary
            key = sql.execute(
                "INSERT INTO interface_revisions(parent,summary,state,task_id,created) VALUES (?,?,?,?,?)",
                (head, summary[:200], packed(state), task_id, time.time()),
            ).lastrowid
            sql.execute("INSERT OR REPLACE INTO settings VALUES ('interface-head',?)", (packed(key),))
            self.prune(sql, key)
            kept = {
                page["digest"]
                for r in sql.execute("SELECT state FROM interface_revisions").fetchall()
                for page in json.loads(r["state"]).get("pages", [])
            }
            for r in sql.execute("SELECT digest FROM interface_files").fetchall():
                if r["digest"] not in kept:
                    sql.execute("DELETE FROM interface_files WHERE digest=?", (r["digest"],))
        return {"revision": key, "summary": summary}

    def prune(self, sql, head):
        while sql.execute("SELECT count(*) FROM interface_revisions").fetchone()[0] > KEEP_REVISIONS:
            busiest = sql.execute(
                "SELECT task_id,count(*) AS total FROM interface_revisions WHERE task_id IS NOT NULL "
                "GROUP BY task_id ORDER BY total DESC LIMIT 1"
            ).fetchone()
            # One chat's many changes merge into fewer steps, so they never push out what was there before.
            merge = busiest and busiest["total"] > KEEP_REVISIONS // 10 + 1
            oldest = sql.execute(
                "SELECT id,parent FROM interface_revisions WHERE id<>? AND (? IS NULL OR task_id=?) ORDER BY id LIMIT 1",
                (head, *[busiest["task_id"] if merge else None] * 2),
            ).fetchone()
            if merge:
                sql.execute(
                    "UPDATE interface_revisions SET parent=? WHERE parent=?", (oldest["parent"], oldest["id"])
                )
            sql.execute("DELETE FROM interface_revisions WHERE id=?", (oldest["id"],))

    def theme(self, args, task_id=None):
        allowed = {"preset", "light", "dark", "mode", "font", "radius", "density", "text_size"}
        if not args or set(args) - allowed:
            raise ValueError(f"A theme change takes any of: {', '.join(sorted(allowed))}.")
        values = {}
        if "preset" in args:
            preset = PRESETS.get(args["preset"])
            if not preset:
                raise ValueError(f"Choose one of these presets: {', '.join(PRESETS)}.")
            values = {k: v for k, v in preset.items() if k not in {"name", "description"}}
            values["preset"] = args["preset"]
        for mode in ("light", "dark"):
            if mode in args:
                values[mode] = valid_palette(mode, args[mode])
        for key, choices in (("mode", ("auto", "light", "dark")), ("font", FONTS), ("density", DENSITIES)):
            if key in args:
                if args[key] not in choices:
                    raise ValueError(f"Choose {key} from: {', '.join(choices)}.")
                values[key] = args[key]
        for key, low, high in (("radius", 0, 24), ("text_size", 13, 22)):
            if key in args:
                if type(args[key]) is not int or not low <= args[key] <= high:
                    raise ValueError(f"{key} is a whole number from {low} to {high}.")
                values[key] = args[key]
        # One palette on its own only makes sense in that mode.
        given = [mode for mode in ("light", "dark") if mode in args]
        if len(given) == 1 and "mode" not in args and "preset" not in args:
            values["mode"] = given[0]

        def change(state, sql):
            if "preset" in args:
                state["theme"] = {}
            if given and "preset" not in args:
                state["theme"].pop("preset", None)
            state["theme"].update(values)

        name = PRESETS[args["preset"]]["name"] if "preset" in args else None
        changed = ", ".join(k.replace("_", " ") for k in args if k != "preset")
        summary = f"Theme: {name}" + (f" with {changed}" if changed else "") if name else f"Theme: {changed}"
        return self.commit(change, summary, task_id)

    def layout(self, args, task_id=None):
        allowed = {"navigation", "home", "chat_width", "sidebar", "sidebar_width", "greeting"}
        if not args or set(args) - allowed:
            raise ValueError(f"A layout change takes any of: {', '.join(sorted(allowed))}.")
        values = {}
        if "navigation" in args:
            nav = args["navigation"]
            if not isinstance(nav, dict) or set(nav) - {"order", "hidden", "labels"}:
                raise ValueError("Navigation takes order, hidden and labels.")
            pages = {"page/" + p["id"] for p in self.state()["pages"]}

            def known(value):
                return (
                    value in VIEWS or value in pages or re.fullmatch(r"plugin/[a-z0-9-]+/[a-z0-9-]+", value)
                )

            for key in ("order", "hidden"):
                items = nav.get(key, [])
                if not isinstance(items, list) or any(not isinstance(i, str) or not known(i) for i in items):
                    raise ValueError(
                        f"navigation.{key} lists screens from: {', '.join([*VIEWS, *sorted(pages)])}."
                    )
            labels = nav.get("labels", {})
            if not isinstance(labels, dict) or any(
                not known(k) or not isinstance(v, str) or not 1 <= len(v.strip()) <= 30
                for k, v in labels.items()
            ):
                raise ValueError("navigation.labels maps a screen to a name of 1 to 30 characters.")
            values["navigation"] = {
                "order": list(dict.fromkeys(nav.get("order", []))),
                "hidden": list(dict.fromkeys(nav.get("hidden", []))),
                "labels": {k: v.strip() for k, v in labels.items()},
            }
        if "home" in args:
            if not isinstance(args["home"], list) or any(s not in HOME for s in args["home"]):
                raise ValueError(f"home lists sections in order from: {', '.join(HOME)}.")
            values["home"] = list(dict.fromkeys(args["home"]))
        if "chat_width" in args:
            if args["chat_width"] not in CHAT_WIDTHS:
                raise ValueError(f"Choose chat_width from: {', '.join(CHAT_WIDTHS)}.")
            values["chat_width"] = args["chat_width"]
        if "sidebar" in args:
            if args["sidebar"] not in {"left", "right"}:
                raise ValueError("Put the sidebar on the left or right.")
            values["sidebar"] = args["sidebar"]
        if "sidebar_width" in args:
            if type(args["sidebar_width"]) is not int or not 200 <= args["sidebar_width"] <= 420:
                raise ValueError("sidebar_width is a whole number of pixels from 200 to 420.")
            values["sidebar_width"] = args["sidebar_width"]
        if "greeting" in args:
            if not isinstance(args["greeting"], str) or len(args["greeting"]) > 120:
                raise ValueError("The greeting is text of up to 120 characters.")
            values["greeting"] = args["greeting"].strip()
        changed = ", ".join(k.replace("_", " ") for k in args)
        return self.commit(lambda state, sql: state["layout"].update(values), f"Layout: {changed}", task_id)

    def styles(self, css, task_id=None):
        css = check_css(css)
        return self.commit(
            lambda state, sql: state.update(css=css), "Custom CSS" if css else "Removed custom CSS", task_id
        )

    def save_page(self, page, task_id=None, edits=None):
        allowed = {"id", "title", "icon", "placement", "html", "height"}
        if not isinstance(page, dict) or set(page) - allowed:
            raise ValueError(f"A page takes: {', '.join(sorted(allowed))}.")
        key = page.get("id")
        if not isinstance(key, str) or not re.fullmatch(r"[a-z][a-z0-9-]{0,47}", key):
            raise ValueError("Give the page an id with lowercase letters, numbers and hyphens.")
        value = {}

        # Two chats can edit one page at the same moment, so its current version is read in here.
        def change(state, sql):
            pages = state["pages"]
            index = next((i for i, p in enumerate(pages) if p["id"] == key), None)
            old = {} if index is None else pages[index]
            html = page.get("html")
            if edits is not None:
                if not old:
                    raise NotFound("This page is not part of the current interface.")
                row = sql.execute("SELECT content FROM interface_files WHERE digest=?", (old["digest"],))
                html = replace_text(row.fetchone()["content"], edits)
            value.update(
                {
                    "id": key,
                    "title": page.get("title", old.get("title", "")),
                    "icon": page.get("icon", old.get("icon", "sparkles")),
                    "placement": page.get("placement", old.get("placement", "page")),
                    "height": page.get("height", old.get("height", 320)),
                }
            )
            if not isinstance(value["title"], str) or not 1 <= len(value["title"].strip()) <= 60:
                raise ValueError("Give the page a title of 1 to 60 characters.")
            value["title"] = value["title"].strip()
            if not isinstance(value["icon"], str) or not re.fullmatch(r"[a-z][a-z0-9-]{0,47}", value["icon"]):
                raise ValueError("The icon is a Lucide icon name such as chart-line.")
            if value["placement"] not in PLACEMENTS:
                raise ValueError(f"Choose a placement from: {', '.join(PLACEMENTS)}.")
            if value["placement"] == "chat":
                # The page belongs to the chat it was placed in, also when another chat edits it.
                places = (task_id, old.get("chat")) if "placement" in page else (old.get("chat"), task_id)
                value["chat"] = next(filter(None, places), None)
                if not value["chat"]:
                    raise ValueError("Ask for this in the chat where the page should appear.")
            if type(value["height"]) is not int or not 80 <= value["height"] <= 1200:
                raise ValueError("The height is a whole number of pixels from 80 to 1200.")
            if html is None and not old:
                raise ValueError("A new page needs html.")
            if html is not None and (not isinstance(html, str) or not html.strip()):
                raise ValueError("The page html is empty.")
            if html is not None and len(html.encode()) > PAGE_BYTES:
                raise ValueError("Keep each page under 300 KB, with its scripts and styles inline.")
            value["digest"] = old["digest"] if html is None else hashlib.sha256(html.encode()).hexdigest()
            if html is not None:
                sql.execute("INSERT OR IGNORE INTO interface_files VALUES (?,?)", (value["digest"], html))
            if old:
                pages[index] = value
            elif len(pages) >= 40:
                raise ValueError("There are already 40 custom pages. Remove one first.")
            else:
                pages.append(value)
            return f"{'Updated' if old else 'Added'} {value['title']}"

        return {**self.commit(change, "", task_id), "page": value}

    def edit_page(self, page_id, edits, task_id=None):
        self.page(page_id)
        if not isinstance(edits, list) or not 1 <= len(edits) <= 40:
            raise ValueError("Send 1 to 40 edits, each with old and new text.")
        return self.save_page({"id": page_id}, task_id, edits)

    def remove_page(self, page_id, task_id=None):
        page, _ = self.page(page_id)

        def change(state, sql):
            state["pages"] = [p for p in state["pages"] if p["id"] != page_id]
            nav = state["layout"].get("navigation")
            if nav:
                name = "page/" + page_id
                nav["order"] = [v for v in nav["order"] if v != name]
                nav["hidden"] = [v for v in nav["hidden"] if v != name]
                nav["labels"].pop(name, None)

        return self.commit(change, f"Removed {page['title']}", task_id)

    # Moving through revisions

    def move(self, revision, summary):
        self.db.set("interface-head", revision)
        return {"revision": revision, "summary": summary}

    def undo(self, revision=None):
        """Undo the latest change, or only the named one, so a newer change is never lost by surprise."""
        if revision is not None and revision != self.head():
            raise Conflict("Something else changed since then. Open Settings → Appearance to go back further.")
        row = self.db.one("SELECT parent,summary FROM interface_revisions WHERE id=?", (self.head(),))
        if not row:
            raise ValueError("There is no interface change to undo.")
        parent = row["parent"]
        if parent and not self.db.one("SELECT 1 FROM interface_revisions WHERE id=?", (parent,)):
            raise ValueError("Older interface changes are no longer kept.")
        return self.move(parent, "Undid " + row["summary"])

    def next_revision(self):
        return self.db.one(
            "SELECT id,summary FROM interface_revisions WHERE parent=? ORDER BY id DESC LIMIT 1",
            (self.head(),),
        )

    def redo(self):
        row = self.next_revision()
        if not row:
            raise ValueError("There is nothing to redo.")
        return self.move(row["id"], "Restored " + row["summary"])

    def restore(self, revision, task_id=None):
        row = self.db.one("SELECT * FROM interface_revisions WHERE id=?", (revision,))
        if not row:
            raise NotFound("That interface revision is no longer kept.")

        def change(state, sql):
            state.clear()
            state.update(json.loads(row["state"]))

        return self.commit(change, f"Went back to “{row['summary']}”", task_id)

    def reset(self, task_id=None):
        def change(state, sql):
            state.clear()
            state.update(json.loads(packed(DEFAULT)))

        return self.commit(change, "Reset to the original interface", task_id)

    # Page storage

    def read_value(self, page_id, key=None):
        self.page(page_id)
        if key is None:
            return {
                "keys": self.db.all(
                    "SELECT key,length(value) AS size,updated FROM interface_storage WHERE page=? ORDER BY key",
                    (page_id,),
                )
            }
        row = self.db.one("SELECT value FROM interface_storage WHERE page=? AND key=?", (page_id, key))
        return {"value": json.loads(row["value"]) if row else None}

    def write_value(self, page_id, key, value, task_id=None):
        self.page(page_id)
        if not isinstance(key, str) or not re.fullmatch(r"[a-zA-Z0-9_.-]{1,64}", key):
            raise ValueError("Use a storage key with letters, numbers, dots, underscores or hyphens.")
        now = time.time()
        with self.db.transaction() as sql:
            if task_id:
                self.keep_previous(sql, page_id, key, now)
            if value is None:
                sql.execute("DELETE FROM interface_storage WHERE page=? AND key=?", (page_id, key))
            else:
                encoded = packed(value)
                if len(encoded) > VALUE_BYTES:
                    raise ValueError("Keep each stored value under 200 KB.")
                used = sql.execute(
                    "SELECT coalesce(sum(length(value)),0) FROM interface_storage WHERE page=? AND key<>?",
                    (page_id, key),
                ).fetchone()[0]
                if used + len(encoded) > STORAGE_BYTES:
                    raise ValueError("This page already stores 2 MB. Remove older values first.")
                sql.execute(
                    "INSERT OR REPLACE INTO interface_storage VALUES (?,?,?,?)", (page_id, key, encoded, now)
                )
            self.data_changed(sql, page_id, bool(task_id))
        return {"saved": True}

    def data_changed(self, sql, page_id, by_bot):
        sql.execute(
            "INSERT OR REPLACE INTO settings VALUES ('interface-data',?)",
            (packed([page_id, time.time(), by_bot]),),
        )

    def keep_previous(self, sql, page_id, key, now):
        """Before a bot writes: keep what the owner had, however often the bot writes after that."""
        where = "WHERE page=? AND key=?"
        current = sql.execute(f"SELECT * FROM interface_storage {where}", (page_id, key)).fetchone()
        kept = sql.execute(f"SELECT * FROM interface_previous {where}", (page_id, key)).fetchone()
        if kept and (not current or current["updated"] == kept["updated"]):
            sql.execute(f"UPDATE interface_previous SET updated=? {where}", (now, page_id, key))
        else:
            sql.execute(
                "INSERT OR REPLACE INTO interface_previous VALUES (?,?,?,?)",
                (page_id, key, current["value"] if current else None, now),
            )

    def replaced(self, page_id=None):
        """Values a bot wrote or deleted and nobody has changed since."""
        return self.db.all(
            "SELECT p.* FROM interface_previous p LEFT JOIN interface_storage s ON s.page=p.page AND s.key=p.key "
            "WHERE (s.key IS NULL AND p.value IS NOT NULL OR s.updated=p.updated) AND (? IS NULL OR p.page=?)",
            (page_id, page_id),
        )

    def restore_data(self, page_id):
        page, _ = self.page(page_id)
        rows = self.replaced(page_id)
        if not rows:
            raise ValueError("No bot changed this page's data since you last did.")
        with self.db.transaction() as sql:
            for row in rows:
                where = (page_id, row["key"])
                sql.execute("DELETE FROM interface_previous WHERE page=? AND key=?", where)
                sql.execute("DELETE FROM interface_storage WHERE page=? AND key=?", where)
                if row["value"] is not None:
                    sql.execute(
                        "INSERT INTO interface_storage VALUES (?,?,?,?)", (*where, row["value"], time.time())
                    )
            self.data_changed(sql, page_id, False)
        return {"restored": len(rows), "summary": f"Put back the data on {page['title']}"}

    # What a page may read. Only the owner's own request reaches this; no bot tool does.

    def share(self, page_id, digest, names):
        page, _ = self.page(page_id)
        if not isinstance(names, list) or any(name not in SHARED for name in names):
            raise ValueError(f"A page can read: {', '.join(SHARED)}.")
        if digest != page["digest"]:
            raise Conflict("This page changed. Look at the new version before you allow it.")
        with self.db.transaction() as sql:
            row = sql.execute("SELECT value FROM settings WHERE key='interface-access'").fetchone()
            kept = {p["id"] for p in self.state()["pages"]}
            access = {k: v for k, v in json.loads(row["value"]).items() if k in kept} if row else {}
            access.pop(page_id, None)
            if names:
                access[page_id] = {"digest": digest, "names": sorted(set(names))}
            sql.execute("INSERT OR REPLACE INTO settings VALUES ('interface-access',?)", (packed(access),))
        return self.snapshot()

    def shared(self, page_id, digest, name):
        """What a page gets when it asks for the owner's data, checked against the permission of this moment."""
        grant = self.db.setting("interface-access", {}).get(page_id)
        if not grant or grant["digest"] != digest or name not in grant["names"]:
            raise NotAllowed("The owner has not allowed this page to read that.")
        if name == "tasks":
            rows = self.db.all(
                "SELECT id,title,status,updated,created,bot_id,pinned FROM tasks WHERE archived=0 "
                "ORDER BY pinned DESC,updated DESC LIMIT 200"
            )
            return [{**row, "pinned": bool(row["pinned"])} for row in rows]
        if name == "jobs":
            rows = self.db.all(
                "SELECT id,name,spec,timezone,next_run,enabled,bot_id FROM schedules WHERE archived=0 ORDER BY created DESC"
            )
            return [{**{k: v for k, v in row.items() if k != "enabled"}, "paused": not row["enabled"]} for row in rows]
        if name == "notes":
            return self.db.all("SELECT id,title,body,updated FROM notes ORDER BY updated DESC LIMIT 100")
        rows = self.db.all("SELECT id,name,profile FROM bots WHERE archived=0 ORDER BY created")
        profiles = [(row, json.loads(row["profile"])) for row in rows]
        return [
            {
                "id": row["id"],
                "name": row["name"],
                "description": profile.get("description") or "",
                "color": profile.get("color") or "blue",
            }
            for row, profile in profiles
        ]

    # The bots' tool and the owner's API share one entry point

    def tool(self, args, task_id=None):
        args = dict(args)
        operation = args.pop("operation", "read")
        match operation:
            case "read":
                return self.describe()
            case "theme":
                return self.theme(args.get("theme") or {}, task_id)
            case "layout":
                return self.layout(args.get("layout") or {}, task_id)
            case "css":
                return self.styles(args.get("css", ""), task_id)
            case "save_page":
                return self.save_page(args.get("page"), task_id)
            case "read_page":
                page, html = self.page(args.get("id"))
                return {**page, "html": html, **self.read_value(page["id"])}
            case "edit_page":
                return self.edit_page(args.get("id"), args.get("edits"), task_id)
            case "remove_page":
                return self.remove_page(args.get("id"), task_id)
            case "get_data":
                return self.read_value(args.get("id"), args.get("key"))
            case "set_data":
                return self.write_value(args.get("id"), args.get("key"), args.get("value"), task_id)
            case "restore_data":
                return self.restore_data(args.get("id"))
            case "history":
                return self.history(20)
            case "undo":
                return self.undo(args.get("revision"))
            case "redo":
                return self.redo()
            case "restore":
                return self.restore(args.get("revision"), task_id)
            case "reset":
                return self.reset(task_id)
        raise ValueError("Unknown interface operation.")


# Runs first in every custom page: the only bridge between the sandbox and ShinBot.
PAGE_PRELUDE = """<script>
(()=>{
  const waiting=new Map(),listeners={};let port,next=1,ready,fitted=0;
  const opened=new Promise(resolve=>{ready=resolve;});
  const call=async(method,...args)=>{await opened;return new Promise((resolve,reject)=>{const id=next++;waiting.set(id,{resolve,reject});port.postMessage({id,method,args});});};
  // Says whether the owner just used this page. The browser vouches for it, so page code cannot.
  const move=(method,text)=>{parent.postMessage('shinbot:used',{targetOrigin:'*',includeUserActivation:true});return call(method,String(text));};
  const theme=values=>{for(const [name,value] of Object.entries(values.colors||{}))document.documentElement.style.setProperty('--'+name,value);document.documentElement.dataset.theme=values.mode;document.documentElement.style.colorScheme=values.mode;};
  // Follow the content until the page chooses a height itself.
  const fit=new ResizeObserver(()=>{const height=Math.ceil(document.body.getBoundingClientRect().height);if(height!==fitted){fitted=height;call('resize',height).catch(()=>{});}});
  addEventListener('DOMContentLoaded',()=>fit.observe(document.body));
  addEventListener('message',event=>{
    if(port||event.source!==parent||event.data!=='shinbot:connect'||!event.ports[0])return;
    port=event.ports[0];
    port.onmessage=({data})=>{
      if(data.event){if(data.event==='theme')theme(data.value);for(const fn of listeners[data.event]||[])fn(data.value);if(data.event==='theme')ready();return;}
      const item=waiting.get(data.id);if(!item)return;waiting.delete(data.id);
      if('error' in data)item.reject(new Error(data.error));else item.resolve(data.value);
    };
    port.postMessage({method:'ready'});
  });
  window.shinbot=Object.freeze({
    storage:Object.freeze({get:key=>call('get',key),set:(key,value)=>call('set',key,value),delete:key=>call('set',key,null)}),
    data:name=>call('data',name),
    compose:text=>move('compose',text),
    open:view=>move('open',view),
    toast:text=>call('toast',String(text)),
    resize:height=>{fit.disconnect();return call('resize',Number(height));},
    on:(event,fn)=>{(listeners[event]??=[]).push(fn);return()=>{listeners[event]=listeners[event].filter(item=>item!==fn);};},
  });
})();
</script>
<style>
:root{font:14.5px/1.5 var(--font,system-ui,sans-serif);color:var(--ink,#111);background:transparent}
*{scrollbar-width:thin;scrollbar-color:var(--line,#ccc) transparent}
body{margin:0;padding:16px;box-sizing:border-box}*{box-sizing:inherit}
a{color:var(--accent)}h1,h2,h3{line-height:1.25;margin:0 0 .5em}
button,input,select,textarea{font:inherit;color:inherit;border:1px solid var(--line,#ccc);border-radius:var(--radius,8px);background:var(--surface,#fff);padding:6px 12px}
button{cursor:pointer;font-weight:550}button.primary{background:var(--primary);color:var(--on-primary);border-color:transparent}
</style>
"""
# "webrtc" is in the standard but no browser follows it yet; see the top of this file.
# allow-forms lets a page handle its own submit event. form-action still stops every form from being sent.
PAGE_POLICY = (
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; "
    "font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'; "
    "frame-ancestors 'self'; webrtc 'block'; sandbox allow-scripts allow-forms"
)


def document(page, html):
    title = page["title"].replace("&", "&amp;").replace("<", "&lt;")
    return (
        f'<!doctype html><html lang="en"><head><meta charset="utf-8"><title>{title}</title>'
        f'<meta name="viewport" content="width=device-width,initial-scale=1">{PAGE_PRELUDE}</head><body>{html}</body></html>'
    )
