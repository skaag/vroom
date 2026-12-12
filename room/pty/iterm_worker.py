"""iTerm2 sessions for the room, run by the bridge (bridge.py, ITerm).

Shares a session with iTerm2 through its Python API: iTerm2 stays attached
and keeps showing it, the room gets a copy of the screen and types into it.
A separate process because the `iterm2` package is not in the bridge's
system Python; the bridge starts it with `uv run --with iterm2`.

The API sends screen cells, not the program's output, so each change is
redrawn as a full screen of ANSI (as for Herdr), which the panel parses as
usual.

JSON lines on stdin:
  {"op": "list", "req": n}
  {"op": "watch", "sub": k, "session": id}
  {"op": "unwatch", "sub": k}
  {"op": "send", "session": id, "text": "..."}
JSON lines on stdout:
  {"ready": true}
  {"req": n, "sessions": [...]}
  {"sub": k, "cols": c, "rows": r, "screen": "..."}
  {"sub": k, "meta": {...}}
  {"sub": k, "error": "..."}
Nothing typed is logged.
"""

import asyncio
import json
import re
import sys
import unicodedata

import iterm2

INFO_EVERY = 1.0  # seconds between re-reading the title, the job, the size


def out(message):
    sys.stdout.write(json.dumps(message) + "\n")
    sys.stdout.flush()


def colour(c, base):
    """SGR parameters for a cell colour; base 30 for text, 40 for background."""
    if c is None:
        return None
    if c.is_standard:
        n = c.standard
        if n < 8:
            return str(base + n)
        if n < 16:
            return str(base + 60 + n - 8)
        return f"{base + 8};5;{n}"
    if c.is_rgb:
        rgb = c.rgb
        return f"{base + 8};2;{rgb.red};{rgb.green};{rgb.blue}"
    return None  # default colour, or something only iTerm2 can draw


def sgr(style):
    if style is None:
        return "0"
    parts = ["0"]
    for flag, code in (
        (style.bold, "1"),
        (style.faint, "2"),
        (style.italic, "3"),
        (style.underline, "4"),
        (style.blink, "5"),
        (style.inverse, "7"),
        (style.invisible, "8"),
        (style.strikethrough, "9"),
    ):
        if flag:
            parts.append(code)
    for c, base in ((style.fg_color, 30), (style.bg_color, 40)):
        code = colour(c, base)
        if code:
            parts.append(code)
    return ";".join(parts)


def wide(ch):
    return bool(ch) and unicodedata.east_asian_width(ch[0]) in ("W", "F")


def render(contents, cols, cursor=True):
    """The screen as ANSI: every line placed explicitly, so a wide character
    counted differently on either side cannot shift the lines below it."""
    parts = ["\x1b[0m\x1b[H\x1b[2J"]
    for y in range(contents.number_of_lines):
        line = contents.line(y)
        parts.append(f"\x1b[{y + 1};1H")
        current = None
        skip = False
        for x in range(cols):
            if skip:  # the right half of a wide character
                skip = False
                continue
            try:
                ch = line.string_at(x)
            except IndexError:
                break
            code = sgr(line.style_at(x))
            if code != current:
                parts.append(f"\x1b[{code}m")
                current = code
            # A cell nothing was ever written to comes back as NUL (Claude
            # Code moves the cursor over gaps instead of printing spaces). A
            # terminal skips NUL without moving, so send it as a space.
            parts.append(ch if ch and ch >= " " else " ")
            skip = wide(ch)
        parts.append("\x1b[0m")
    # The cursor's row counts from the start of the scrollback, not the top
    # of the screen: take off where the screen starts. (Used as it came, it
    # put the cursor hundreds of rows down, off the panel.)
    at = contents.cursor_coord
    top = contents.windowed_coord_range.coordRange.start.y
    row = min(max(at.y - top, 0), contents.number_of_lines - 1)
    parts.append(f"\x1b[{row + 1};{at.x + 1}H")
    parts.append("\x1b[?25h" if cursor else "\x1b[?25l")
    return "".join(parts)


# Claude Code puts its state at the front of the tab title: a turning
# spinner while it works, ✳ when it waits for you. iTerm2 adds "(job)".
SPINNER = set("◐◓◑◒⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏·✢✶✻✽")


def status_of(info):
    title = re.sub(r"\s*\([^)]*\)$", "", info["name"] or "")
    status = None
    if info["claude"] and title:
        if title[0] == "✳":
            status = "idle"
        elif title[0] in SPINNER:
            status = "working"
        if status:
            title = title[1:].strip()
    return {"agent": "claude" if info["claude"] else None, "status": status, "title": title}


async def describe(session):
    async def var(name):
        try:
            return await session.async_get_variable(name)
        except Exception:  # an unknown variable is just missing
            return None

    command = await var("commandLine") or ""
    job = await var("jobName") or ""
    return {
        "session": session.session_id,
        "name": session.name,
        "tty": await var("tty"),
        "job": job,
        # Claude Code runs as node, with "claude" as a word in its command line.
        "claude": job == "claude" or re.search(r"(^|[/\s])claude(\s|$)", command) is not None,
        "path": await var("path"),
        "cols": session.grid_size.width,
        "rows": session.grid_size.height,
    }


async def main(connection):
    app = await iterm2.async_get_app(connection)
    watches = {}

    def find(session_id):
        return app.get_session_by_id(session_id)

    async def watch(sub, session_id):
        session = find(session_id)
        if session is None:
            out({"sub": sub, "error": "no such iTerm2 session"})
            return
        last = None
        last_meta = None
        info = None
        info_at = 0.0
        loop = asyncio.get_running_loop()
        try:
            async with session.get_screen_streamer(want_contents=False) as streamer:
                while True:
                    # The title, the job and the size change rarely, and each
                    # is a round trip to iTerm2: read them once a second, not
                    # before every keystroke's redraw.
                    if info is None or loop.time() - info_at > INFO_EVERY:
                        info = await describe(session)
                        info_at = loop.time()
                        meta = {"pane": session_id, **status_of(info)}
                        if meta != last_meta:
                            last_meta = meta
                            out({"sub": sub, "meta": meta})
                    cols, rows = info["cols"], info["rows"]
                    screen = render(await session.async_get_screen_contents(), cols)
                    if (cols, rows, screen) != last:
                        last = (cols, rows, screen)
                        out({"sub": sub, "cols": cols, "rows": rows, "screen": screen})
                    # Redraw as soon as iTerm2 says the screen changed: reading
                    # and rebuilding a full screen takes about 8 ms, so there
                    # is no need to wait and merge changes; waiting was lag.
                    await streamer.async_get()
        except asyncio.CancelledError:
            raise
        except Exception as error:  # the session closed, or iTerm2 quit
            out({"sub": sub, "error": str(error)[:120] or type(error).__name__})

    out({"ready": True})
    reader = asyncio.StreamReader()
    loop = asyncio.get_running_loop()
    await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(reader), sys.stdin)
    while True:
        line = await reader.readline()
        if not line:
            return
        try:
            request = json.loads(line)
        except json.JSONDecodeError:
            continue
        op = request.get("op")
        if op == "list":
            await app.async_refresh()
            sessions = []
            for window in app.terminal_windows:
                for tab in window.tabs:
                    for session in tab.sessions:
                        info = await describe(session)
                        sessions.append({**info, **status_of(info)})
            out({"req": request["req"], "sessions": sessions})
        elif op == "watch":
            watches[request["sub"]] = asyncio.create_task(watch(request["sub"], request["session"]))
        elif op == "unwatch":
            task = watches.pop(request["sub"], None)
            if task:
                task.cancel()
        elif op == "resize":
            # From the panel's − and +: the session's rows and columns, which
            # resizes its iTerm2 window on the Mac too (the size is iTerm2's).
            session = find(request["session"])
            if session is not None:
                try:
                    await session.async_set_grid_size(iterm2.util.Size(int(request["cols"]), int(request["rows"])))
                except Exception as error:
                    out({"sub": request.get("sub"), "error": f"resize: {error}"[:120]})
        elif op == "send":
            session = find(request["session"])
            if session is not None:
                await session.async_send_text(request["text"])


if __name__ == "__main__":
    iterm2.run_until_complete(main)
