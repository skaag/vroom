"""The bridge: local services for the room, on 127.0.0.1 only.

node-pty's prebuild fails to spawn on the Node this machine runs (26.8.2);
Python's pty module does not have that problem. One process serves every
socket the room needs (the SOCKETS table at the bottom): shells and SSH in
PTYs, tmux control mode, the Herdr and iTerm2 APIs, the room's Chrome, Mac
window capture, dictation (Whisper), key cards, prefs, and pairing. Each
connection must carry a paired key except the pairing socket (authorized).

Frames, both ways on the terminal sockets:

    4 byte big-endian length, then that many bytes.

Client to server: those bytes are written to the PTY (or tmux pane, or
Herdr/iTerm2 input). A frame may be the text "resize <cols> <rows>".
Server to client: PTY output, unmodified. tmux, Herdr and iTerm2 send
"VROOM size <cols> <rows>" and repaints between their own frames.
"""

import asyncio
import base64
import contextlib
import hmac
import json
import os
import pty
import secrets
import shlex
import shutil
import struct
import sys
from urllib.parse import parse_qs, urlparse

import websockets

SHELL = os.environ.get("SHELL", "/bin/zsh")
PORT = int(os.environ.get("VROOM_PTY_PORT", "4748"))
TMUX_PORT = int(os.environ.get("VROOM_TMUX_PORT", "4749"))
TMUX_SESSION = os.environ.get("VROOM_TMUX_SESSION", "vroom")
HERDR_PORT = int(os.environ.get("VROOM_HERDR_PORT", "4750"))
CATALOG_PORT = int(os.environ.get("VROOM_CATALOG_PORT", "4751"))
SSH_PORT = int(os.environ.get("VROOM_SSH_PORT", "4752"))
VROOM_DIR = os.path.expanduser(os.environ.get("VROOM_DIR", "~/.config/vroom"))
TOKEN_FILE = os.path.join(VROOM_DIR, "master.key")
DEVICES_FILE = os.path.join(VROOM_DIR, "devices.json")
PAIR_PORT = int(os.environ.get("VROOM_PAIR_PORT", "4753"))
PREFS_PORT = int(os.environ.get("VROOM_PREFS_PORT", "4754"))
PREFS_DIR = os.path.join(VROOM_DIR, "prefs")
KEYLOG_PORT = int(os.environ.get("VROOM_KEYLOG_PORT", "4755"))
DICTATE_PORT = int(os.environ.get("VROOM_DICTATE_PORT", "4756"))
ITERM_PORT = int(os.environ.get("VROOM_ITERM_PORT", "4757"))
KEYS_PORT = int(os.environ.get("VROOM_KEYS_PORT", "4760"))
BROWSER_PORT = int(os.environ.get("VROOM_BROWSER_PORT", "4758"))
WINDOW_PORT = int(os.environ.get("VROOM_WINDOW_PORT", "4759"))
# Mac windows: the vroom-windows service (windows/main.swift), its own
# LaunchAgent (launchd/io.devhost.vroom.windows.plist), on this socket.
WINDOWS_SOCKET = os.path.join(VROOM_DIR, "windows.sock")
# The room's own Chrome: its DevTools port, on this Mac only. A harness can
# drive the same browser: chrome-devtools-mcp --browser-url=http://127.0.0.1:9223
CHROME_DEBUG_PORT = int(os.environ.get("VROOM_CHROME_DEBUG_PORT", "9223"))
CHROME = os.environ.get("VROOM_CHROME", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
CHROME_PROFILE = os.path.join(VROOM_DIR, "browser")
BROWSER_VIEW = (1280, 800)  # CSS pixels the page is laid out for
# A visible Chrome window on the Mac by default: sites (Google, DuckDuckGo)
# put a headless Chrome behind bot checks. VROOM_BROWSER_HEADLESS=1 hides it.
BROWSER_HOME = os.environ.get("VROOM_BROWSER_HOME", "https://duckduckgo.com")
BROWSER_SEARCH = os.environ.get("VROOM_BROWSER_SEARCH", "https://duckduckgo.com/?q=")


def write_private(path, text):
    os.makedirs(os.path.dirname(path), mode=0o700, exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(text)


def load_master():
    """A long key for scripts and tests. Nobody types it; browsers pair with
    a 4-digit code instead (serve_pair) and get a key of their own."""
    try:
        with open(TOKEN_FILE) as f:
            token = f.read().strip()
        if len(token) >= 24:
            return token
    except FileNotFoundError:
        pass
    token = secrets.token_urlsafe(24)
    write_private(TOKEN_FILE, token + "\n")
    return token


MASTER = load_master()


def digest(token):
    import hashlib

    return hashlib.sha256(token.encode()).hexdigest()


def load_devices():
    """Paired browsers, by the SHA-256 of their key. The keys themselves are
    only ever in the browsers."""
    try:
        with open(DEVICES_FILE) as f:
            return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        return {}


def device_label(offered):
    """Who a key belongs to: the label it was paired with, "master" for the
    master key, or None if it is not a key at all."""
    if not offered:
        return None
    if hmac.compare_digest(offered.encode(), MASTER.encode()):
        return "master"
    device = load_devices().get(digest(offered))
    return device["label"] if device else None


def token_ok(offered):
    return device_label(offered) is not None


def select_subprotocol(connection, subprotocols):
    """The page offers its saved key as a WebSocket subprotocol: a header,
    not a URL, so the key never lands in a log or browser history. Echo an
    offered key back only if it belongs to a paired device (or is master).
    """
    for offered in subprotocols:
        if device_label(offered) is not None:
            return offered
    return None


def authorized(handler, lasting=False):
    """Close any connection that does not carry a key (4401).

    The page server listens on every network interface so the headset can
    reach it, and it forwards these sockets here. Without this check, anyone
    on the same network or tailnet could open a shell on this Mac.

    `lasting` connections keep the Mac's display awake while they are open
    (see AWAKE below); the SOCKETS table says which.
    """

    async def guarded(ws):
        query = parse_qs(urlparse(ws.request.path).query)
        # The key comes as a subprotocol (a header); the query string is
        # still accepted for scripts and older pages.
        offered = ws.subprotocol or (query.get("token") or [""])[0].strip()
        label = device_label(offered)
        if label is None:
            print(f"refused {ws.remote_address}: not paired", flush=True)
            await ws.close(4401, "not paired")
            return
        ws.vroom_device = label
        if lasting:
            await room_opened()
        try:
            await handler(ws)
        finally:
            if lasting:
                room_closed()

    return guarded


# While the room is open (its prefs connection, a panel), keep the Mac's
# display awake. Asleep, it soon locks, and a locked Mac draws no windows:
# Mac-window panels go black, and nothing can bring them back from the
# headset. Stops a while after the room closes, so a reload does not let it
# lapse. VROOM_KEEP_AWAKE=0 turns this off. Which sockets count is the
# `lasting` flag in the SOCKETS table below.
AWAKE = {"open": 0, "proc": None, "stop": None}
AWAKE_AFTER = 120  # seconds the display stays awake after the room closes


async def room_opened():
    AWAKE["open"] += 1
    if AWAKE["stop"]:
        AWAKE["stop"].cancel()
        AWAKE["stop"] = None
    if os.environ.get("VROOM_KEEP_AWAKE") == "0":
        return
    if AWAKE["proc"] is None or AWAKE["proc"].returncode is not None:
        AWAKE["proc"] = await asyncio.create_subprocess_exec("caffeinate", "-d")
        print("awake: keeping the display on while the room is open", flush=True)


def room_closed():
    AWAKE["open"] -= 1
    if AWAKE["open"] > 0:
        return

    def let_sleep():
        AWAKE["stop"] = None
        if AWAKE["open"] == 0 and AWAKE["proc"] and AWAKE["proc"].returncode is None:
            AWAKE["proc"].terminate()
            print("awake: the room is closed, the display may sleep", flush=True)

    AWAKE["stop"] = asyncio.get_running_loop().call_later(AWAKE_AFTER, let_sleep)


# One pairing at a time. A code is 4 digits, shown on this Mac, good for
# 2 minutes and 3 tries; a new one can be asked for every 30 seconds. So a
# guesser on the network gets 3 chances in 10,000 per attempt, and every
# attempt puts a dialog on your screen.
PAIRING = {"pin": None, "expires": 0.0, "tries": 0, "issued": float("-inf")}
PIN_LIFETIME = 120
PIN_TRIES = 3
PIN_COOLDOWN = 30


async def show_pin(pin):
    """A dialog on this Mac. Not awaited to completion: it closes itself."""
    script = (
        f'display dialog "Vroom pairing code\\n\\n{pin}\\n\\nType it on the headset. '
        f'It expires in 2 minutes." with title "Vroom" buttons {{"OK"}} default button 1 '
        f'giving up after {PIN_LIFETIME}'
    )
    proc = await asyncio.create_subprocess_exec(
        "osascript", "-e", script, stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL
    )
    asyncio.get_running_loop().create_task(proc.wait())


# A QR code in the VROOM app pairs without a code: it holds the room's
# address and a ticket, a long random string good for one pairing within
# 2 minutes. Only the master key (on this Mac, read by the app) can ask for
# one, and each new ticket replaces the last.
TICKET = {"value": None, "expires": 0.0}
TICKET_LIFETIME = 120


def add_device(label):
    import time

    token = secrets.token_urlsafe(32)
    devices = load_devices()
    devices[digest(token)] = {"label": label, "paired": time.strftime("%Y-%m-%d %H:%M")}
    write_private(DEVICES_FILE, json.dumps(devices, indent=2) + "\n")
    print(f"paired {label}", flush=True)
    return token


async def serve_pair(ws):
    """The only socket that works without a key: trade a 4-digit code, or a
    QR code's ticket, for one.

    Page to bridge, JSON:
      {"start": true, "label": "..."}    ask for a code on the Mac
      {"pin": "1234"}                    answer it
      {"ticket": "...", "label": "..."}  a ticket from the QR code
    Bridge to page, JSON: {"waiting": seconds}, {"token": key}, or {"error": why}.
    The VROOM app, with the master key: {"issue": key} gets
    {"ticket": "...", "expires": seconds}.
    """
    import time

    label = "browser"
    async for message in ws:
        try:
            request = json.loads(message)
        except (TypeError, json.JSONDecodeError):
            continue
        if not isinstance(request, dict):
            continue
        now = time.monotonic()
        if "issue" in request:
            if device_label(str(request["issue"])) != "master":
                await ws.send(json.dumps({"error": "not the master key"}))
                continue
            TICKET.update(value=secrets.token_urlsafe(24), expires=now + TICKET_LIFETIME)
            await ws.send(json.dumps({"ticket": TICKET["value"], "expires": TICKET_LIFETIME}))
        elif "ticket" in request:
            offered = str(request["ticket"])
            live = TICKET["value"] and now < TICKET["expires"]
            if live and hmac.compare_digest(offered.encode(), TICKET["value"].encode()):
                TICKET.update(value=None)  # good once
                token = add_device(str(request.get("label") or "browser")[:80] + " (QR)")
                await ws.send(json.dumps({"token": token}))
            else:
                await ws.send(json.dumps({"error": "this QR code has expired: scan the new one"}))
        elif request.get("start"):
            label = str(request.get("label") or label)[:80]
            live = PAIRING["pin"] and now < PAIRING["expires"]
            if not live and now - PAIRING["issued"] >= PIN_COOLDOWN:
                PAIRING.update(
                    pin=f"{secrets.randbelow(10000):04d}",
                    expires=now + PIN_LIFETIME,
                    tries=0,
                    issued=now,
                )
                print(f"pairing code requested by {label}", flush=True)
                await show_pin(PAIRING["pin"])
            if PAIRING["pin"] and now < PAIRING["expires"]:
                await ws.send(json.dumps({"waiting": int(PAIRING["expires"] - now)}))
            else:
                await ws.send(json.dumps({"error": f"wait {int(PIN_COOLDOWN - (now - PAIRING['issued'])) + 1}s"}))
        elif "pin" in request:
            if not PAIRING["pin"] or now >= PAIRING["expires"]:
                await ws.send(json.dumps({"error": "expired"}))
                continue
            PAIRING["tries"] += 1
            if hmac.compare_digest(str(request["pin"]).strip().encode(), PAIRING["pin"].encode()):
                PAIRING.update(pin=None)
                token = add_device(label)
                await ws.send(json.dumps({"token": token}))
            elif PAIRING["tries"] >= PIN_TRIES:
                PAIRING.update(pin=None)
                await ws.send(json.dumps({"error": "too many tries"}))
            else:
                await ws.send(json.dumps({"error": "wrong code", "left": PIN_TRIES - PAIRING["tries"]}))
HERDR_SOCK = os.path.expanduser(os.environ.get("VROOM_HERDR_SOCK", "~/.config/herdr/herdr.sock"))


# A terminal frame: a paste, or a screen of output. A client that announces
# more than this is refused, not buffered.
MAX_FRAME = 8 << 20


class Frames:
    """The 4-byte length-prefixed frames a client sends, buffered and cut.

    feed() takes whatever arrived and returns the complete frames. One
    implementation for every terminal adapter (PTY, tmux, Herdr, iTerm2):
    they had five copies of this loop between them.
    """

    def __init__(self, max_size=MAX_FRAME):
        self.pending = bytearray()
        self.max_size = max_size

    def feed(self, chunk):
        self.pending += chunk
        frames = []
        while len(self.pending) >= 4:
            length = struct.unpack(">I", self.pending[:4])[0]
            if length > self.max_size:
                raise ValueError(f"frame too large: {length}")
            if len(self.pending) < 4 + length:
                break
            frames.append(bytes(self.pending[4 : 4 + length]))
            del self.pending[: 4 + length]
        return frames


async def emit(ws, data):
    """One framed message to the page."""
    if data:
        await ws.send(struct.pack(">I", len(data)) + data)


async def run_in_pty(ws, argv):
    """Run argv in a fresh PTY and connect it to the socket. The process ends
    when the socket closes, and the socket closes when the process ends."""
    master, slave = pty.openpty()
    pid = os.fork()
    if pid == 0:
        os.setsid()
        os.dup2(slave, 0)
        os.dup2(slave, 1)
        os.dup2(slave, 2)
        os.close(master)
        os.close(slave)
        # launchd starts the bridge without a terminal type; programs like
        # btop fall back to no colour without one.
        os.environ["TERM"] = "xterm-256color"
        os.environ["COLORTERM"] = "truecolor"
        os.execvp(argv[0], argv)
    os.close(slave)
    loop = asyncio.get_running_loop()
    pending = Frames()

    def on_output():
        try:
            data = os.read(master, 65536)
        except OSError:
            data = b""
        if data:
            loop.create_task(emit(ws, data))
        else:
            # The shell exited or the SSH connection dropped.
            loop.remove_reader(master)
            loop.create_task(ws.close(1000, "process exited"))

    loop.add_reader(master, on_output)
    try:
        async for message in ws:
            chunk = message.encode() if isinstance(message, str) else message
            for frame in pending.feed(chunk):
                text = frame.decode("utf-8", "replace")
                if text.startswith("resize "):
                    import fcntl
                    import termios
                    cols, rows = text.split()[1:3]
                    buf = struct.pack("HHHH", int(rows), int(cols), 0, 0)
                    fcntl.ioctl(master, termios.TIOCSWINSZ, buf)
                else:
                    os.write(master, frame)
    except websockets.exceptions.ConnectionClosed:
        pass
    except ValueError:
        await ws.close(1009, "frame too large")
    finally:
        loop.remove_reader(master)
        try:
            os.kill(pid, 15)
        except OSError:
            pass
        os.close(master)


async def serve(ws):
    """A local login shell, with your prompt and PATH, like a new iTerm2 tab."""
    await run_in_pty(ws, [SHELL, "-l"])


# Git remotes are in ~/.ssh/config too, but they are not somewhere to log in.
GIT_HOSTS = ("github.com", "gitlab.com", "bitbucket.org", "ssh.dev.azure.com")


def ssh_config_hosts():
    """Host aliases from ~/.ssh/config and the files it includes, in order.
    Patterns (*, ?, !) are rules, not hosts, and are skipped."""
    import glob

    seen = []

    def read(path, depth=0):
        if depth > 8:
            return
        try:
            with open(path) as f:
                lines = f.read().splitlines()
        except OSError:
            return
        for raw in lines:
            words = raw.strip().split()
            if not words or words[0].startswith("#"):
                continue
            keyword = words[0].lower()
            if keyword == "include":
                for pattern in words[1:]:
                    pattern = os.path.expanduser(pattern)
                    if not os.path.isabs(pattern):
                        pattern = os.path.join(os.path.expanduser("~/.ssh"), pattern)
                    for included in sorted(glob.glob(pattern)):
                        read(included, depth + 1)
            elif keyword == "host":
                for name in words[1:]:
                    if any(c in name for c in "*?!") or name in seen:
                        continue
                    if any(name == g or name.endswith("." + g) or name.startswith("gitlab.") for g in GIT_HOSTS):
                        continue
                    seen.append(name)

    read(os.path.expanduser("~/.ssh/config"))
    return seen


async def ssh_resolved(alias):
    """What ssh itself would use for an alias: user, hostname, port, keys."""
    proc = await asyncio.create_subprocess_exec(
        "ssh", "-G", "--", alias, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL
    )
    out, _ = await proc.communicate()
    info = {"host": alias, "identityfiles": []}
    for line in out.decode().splitlines():
        key, _, value = line.partition(" ")
        if key in ("user", "hostname", "port"):
            info[key] = value
        elif key == "identityfile":
            info["identityfiles"].append(os.path.expanduser(value))
    return info


async def serve_ssh(ws):
    """An SSH session to a host alias from ~/.ssh/config, in a PTY.

    The system ssh, not a library: your config, agent, ProxyJump and
    known_hosts apply exactly as they do in a terminal. Only aliases listed in
    the config are accepted, so a page cannot hand ssh arbitrary arguments.
    """
    query = parse_qs(urlparse(ws.request.path).query)
    alias = (query.get("host") or [""])[0]
    if alias not in ssh_config_hosts():
        await ws.close(4404, "unknown host")
        return
    await run_in_pty(ws, ["ssh", "-tt", "--", alias])


async def fingerprint(args):
    """Lines like '256 SHA256:abc… comment (ED25519)' from ssh-add or ssh-keygen."""
    proc = await asyncio.create_subprocess_exec(
        *args, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL
    )
    out, _ = await proc.communicate()
    keys = []
    for line in out.decode().splitlines():
        words = line.split()
        if len(words) < 3 or not words[1].startswith("SHA256:"):
            continue
        keys.append({
            "bits": int(words[0]) if words[0].isdigit() else None,
            "fingerprint": words[1],
            "comment": " ".join(words[2:-1]),
            "type": words[-1].strip("()"),
        })
    return keys


async def ssh_keys(hosts):
    """Key cards: public facts only. Fingerprints come from ssh-add -l (keys
    in the agent) and ssh-keygen -l on .pub files. Private key files are never
    opened, by this or anything it calls."""
    import glob

    cards = {}
    for key in await fingerprint(["ssh-add", "-l", "-E", "sha256"]):
        cards[key["fingerprint"]] = {**key, "agent": True, "file": None, "hosts": []}

    public_files = set(glob.glob(os.path.expanduser("~/.ssh/*.pub")))
    for info in hosts:
        for identity in info["identityfiles"]:
            if os.path.exists(identity + ".pub"):
                public_files.add(identity + ".pub")
    by_file = {}
    for pub in sorted(public_files):
        for key in await fingerprint(["ssh-keygen", "-l", "-E", "sha256", "-f", pub]):
            card = cards.setdefault(key["fingerprint"], {**key, "agent": False, "file": None, "hosts": []})
            card["file"] = pub.replace(os.path.expanduser("~"), "~")
            by_file[pub[: -len(".pub")]] = card

    for info in hosts:
        for identity in info["identityfiles"]:
            card = by_file.get(identity)
            if card and info["host"] not in card["hosts"]:
                card["hosts"].append(info["host"])

    # How stale each key looks: when it was made (its .pub file's birth),
    # and the last time you ssh'd to a host it is used for (shell history).
    # A key offered to every host counts every ssh.
    last = last_ssh_by_host()
    names = {info["host"]: {info["host"], info.get("hostname")} for info in hosts}
    everywhere = len(hosts) > 1
    for pub, card in by_file.items():
        try:
            card["created"] = int(os.stat(pub + ".pub").st_birthtime)
        except (OSError, AttributeError):
            pass
    for card in cards.values():
        if everywhere and len(card["hosts"]) == len(hosts):
            targets = set(last)
        else:
            targets = set().union(*(names.get(h, {h}) for h in card["hosts"])) if card["hosts"] else set()
        times = [last[h] for h in targets if h in last]
        card["lastSsh"] = max(times) if times else None
    return list(cards.values())


def last_ssh_by_host():
    """{host: unix time} of the last `ssh` to each host in zsh's history.
    Only ssh lines are read, and only the host and the time are kept: never
    the rest of a command (history can hold anything)."""
    import re
    import shlex

    path = os.environ.get("HISTFILE") or os.path.expanduser("~/.zsh_history")
    # Options of ssh that take a value: skipped with it to reach the host.
    with_value = set("BbcDEeFIiJLlmOoPpQRSWw")
    last = {}
    try:
        with open(path, "rb") as f:
            for raw in f:
                match = re.match(rb"^: (\d+):\d+;ssh (.*)", raw)
                if not match:
                    continue
                try:
                    words = shlex.split(match.group(2).decode("utf-8", "replace"))
                except ValueError:
                    continue
                i = 0
                while i < len(words) and words[i].startswith("-"):
                    flag = words[i]
                    i += 2 if len(flag) == 2 and flag[1] in with_value else 1
                if i < len(words):
                    host = words[i].split("@")[-1]
                    last[host] = max(last.get(host, 0), int(match.group(1)))
    except OSError:
        pass
    return last


async def public_key_text(fingerprint_wanted):
    """The public key with this fingerprint, as a line for authorized_keys:
    from its .pub file, or from ssh-agent (ssh-add -L). Never the private key."""
    import glob

    for pub in glob.glob(os.path.expanduser("~/.ssh/*.pub")):
        found = await fingerprint(["ssh-keygen", "-l", "-E", "sha256", "-f", pub])
        if found and found[0]["fingerprint"] == fingerprint_wanted:
            with open(pub) as f:
                return f.read().strip()
    proc = await asyncio.create_subprocess_exec(
        "ssh-add", "-L", stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL
    )
    out, _ = await proc.communicate()
    for line in out.decode().splitlines():
        check = await asyncio.create_subprocess_exec(
            "ssh-keygen", "-l", "-E", "sha256", "-f", "-",
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
        )
        printed, _ = await check.communicate(line.encode())
        if fingerprint_wanted in printed.decode():
            return line.strip()
    return None


async def serve_keys(ws):
    """Key card actions. {"copy": <fingerprint>} puts that public key on the
    Mac's clipboard, ready to paste into GitHub or authorized_keys. Replies
    {"copied": <fingerprint>} or {"error": ...}."""
    try:
        async for message in ws:
            try:
                wanted = json.loads(message).get("copy")
            except (TypeError, json.JSONDecodeError, AttributeError):
                continue
            if not isinstance(wanted, str) or not wanted.startswith("SHA256:"):
                continue
            text = await public_key_text(wanted)
            if text is None:
                await ws.send(json.dumps({"error": "no public key for that fingerprint"}))
                continue
            proc = await asyncio.create_subprocess_exec("pbcopy", stdin=asyncio.subprocess.PIPE)
            await proc.communicate(text.encode())
            await ws.send(json.dumps({"copied": wanted}))
    except websockets.exceptions.ConnectionClosed:
        pass


def unescape(data):
    """tmux control mode writes a byte as \\ooo so a notification stays one line."""
    out = bytearray()
    i = 0
    while i < len(data):
        if (
            data[i] == 0x5C
            and i + 3 < len(data)
            and all(48 <= data[i + n] <= 55 for n in (1, 2, 3))
        ):
            out.append(int(data[i + 1 : i + 4], 8))
            i += 4
        else:
            out.append(data[i])
            i += 1
    return bytes(out)


async def serve_tmux(ws):
    """Share an existing tmux session with whoever else is attached to it.

    tmux keeps one size per window. With `window-size latest` (the default)
    the client used most recently decides it, and every other client is told.
    This client attaches with `ignore-size`, so the headset never shrinks
    iTerm2's window. It asks tmux what size was settled, tells the panel to be
    exactly that size, and then streams the pane's raw output. Output addressed
    to a 173x43 pane only draws correctly on a 173x43 terminal.

    Frames to the page:
      "VROOM size <cols> <rows>\n" followed by a full repaint of the pane
      raw pane output (%output), between repaints
    """
    query = parse_qs(urlparse(ws.request.path).query)
    session = (query.get("session") or [TMUX_SESSION])[0]
    # Quoted for tmux's own command parser, which reads what we write to it.
    target = shlex.quote(session)
    proc = await asyncio.create_subprocess_exec(
        "tmux", "-C", "attach-session", "-f", "ignore-size", "-t", session,
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
    )
    loop = asyncio.get_running_loop()
    incoming = Frames()
    line_buf = bytearray()
    # Replies to our own commands arrive as %begin ... %end blocks, in the
    # order the commands were sent. Tag each command so its reply is known.
    expecting = []
    block = None
    pane = None  # "%3": only this pane's output is ours to draw
    size = None  # (cols, rows, cursor_x, cursor_y) for the repaint in flight
    # From the moment a repaint is requested until its capture arrives, drop
    # output. The capture already includes it, and replaying it would draw
    # it twice.
    repainting = False
    # Output from one read of the tmux pipe goes out as one message. btop
    # produces hundreds of %output lines per refresh; one WebSocket frame per
    # line is what the headset was choking on.
    pending = bytearray()

    def flush():
        if pending:
            loop.create_task(emit(ws, bytes(pending)))
            pending.clear()

    def command(tag, text):
        expecting.append(tag)
        proc.stdin.write(text.encode() + b"\n")

    def repaint():
        nonlocal repainting
        if repainting:
            return
        repainting = True
        command(
            "size",
            f"display-message -p -t {target} "
            "'#{pane_id} #{pane_width} #{pane_height} #{cursor_x} #{cursor_y}'",
        )
        command("capture", f"capture-pane -e -p -t {target}")

    def on_reply(tag, lines):
        nonlocal pane, size, repainting
        if tag == "size" and lines:
            pane_id, cols, rows, cx, cy = lines[0].decode().split()
            pane = pane_id
            size = (int(cols), int(rows), int(cx), int(cy))
        elif tag == "capture" and size:
            cols, rows, cx, cy = size
            body = b"\x1b[0m\r\n".join(lines[:rows])
            screen = (
                f"VROOM size {cols} {rows}\n".encode()
                + b"\x1b[0m\x1b[H\x1b[2J"
                + body
                + b"\x1b[0m"
                + f"\x1b[{cy + 1};{cx + 1}H".encode()
            )
            # Output queued before the capture is already inside it. Send it
            # first, so the repaint lands on top of it, not under it.
            flush()
            loop.create_task(emit(ws, screen))
            repainting = False

    def take_lines(chunk):
        nonlocal block, repainting
        line_buf.extend(chunk)
        while b"\n" in line_buf:
            line, _, _ = line_buf.partition(b"\n")
            del line_buf[: len(line) + 1]
            if block is not None:
                if line.startswith((b"%end ", b"%error ")) and line.split()[-1] == b"1":
                    tag = expecting.pop(0) if expecting else None
                    lines, block = block, None
                    if tag and not line.startswith(b"%error "):
                        on_reply(tag, lines)
                    elif tag == "capture":
                        repainting = False
                else:
                    block.append(line)
            elif line.startswith(b"%begin "):
                # flags 1: a reply to a command this client sent.
                if line.split()[-1] == b"1":
                    block = []
            elif line.startswith(b"%output "):
                _, pane_id, payload = line.split(b" ", 2)
                if not repainting and pane_id.decode() == pane:
                    pending.extend(unescape(payload))
            elif line.startswith((
                b"%layout-change",
                b"%window-pane-changed",
                b"%session-window-changed",
                b"%session-changed",
            )):
                # iTerm2 was resized, or it switched window or pane.
                repaint()

    async def read_tmux():
        while True:
            chunk = await proc.stdout.read(65536)
            if not chunk:
                return
            take_lines(chunk)
            flush()

    reader = asyncio.create_task(read_tmux())
    repaint()
    await proc.stdin.drain()
    try:
        async for message in ws:
            chunk = message.encode() if isinstance(message, str) else message
            for frame in incoming.feed(chunk):
                if frame.startswith(b"resize "):
                    # The panel follows the pane. It never sizes it.
                    continue
                hex_bytes = " ".join(f"{b:02x}" for b in frame)
                command("ignore", f"send-keys -t {pane or target} -H {hex_bytes}")
                await proc.stdin.drain()
    except websockets.exceptions.ConnectionClosed:
        return
    except ValueError:
        await ws.close(1009, "frame too large")
    finally:
        reader.cancel()
        proc.kill()


class HerdrError(Exception):
    pass


async def herdr_call(method, params):
    """One request on Herdr's socket: a line of JSON out, a line of JSON back."""
    reader, writer = await asyncio.open_unix_connection(HERDR_SOCK, limit=8 << 20)
    try:
        writer.write((json.dumps({"id": "vroom", "method": method, "params": params}) + "\n").encode())
        await writer.drain()
        reply = json.loads(await reader.readline())
    finally:
        writer.close()
    if "error" in reply:
        raise HerdrError(reply["error"])
    return reply["result"]


def pick_pane(panes):
    """The first pane running an agent, else the focused one, else any."""
    for choose in (lambda p: p.get("agent"), lambda p: p.get("focused"), lambda p: True):
        for pane in panes:
            if choose(pane):
                return pane["pane_id"]
    return None


# What a terminal sends for a key, and Herdr's name for that key. Herdr
# takes printable text as text and everything else as a named key; control
# bytes sent as text did nothing in a Claude Code pane (Backspace, above all).
HERDR_KEYS = {
    "\x7f": "backspace",
    "\x08": "backspace",
    "\r": "enter",
    # Line feed is Ctrl+J, not Enter (Enter sends \r). Claude Code reads it
    # as a line break in the prompt; dictation's "new line" relies on that.
    "\n": "ctrl+j",
    "\t": "tab",
    "\x1b[A": "up",
    "\x1b[B": "down",
    "\x1b[C": "right",
    "\x1b[D": "left",
    "\x1b[Z": "shift+tab",
}


def herdr_inputs(data):
    """Split terminal input into Herdr sends: ("text", str) or ("keys", [names]).

    Escape sequences without a Herdr key name (Home, End, Page Up/Down,
    Delete) go through as text, byte for byte.
    """
    sends = []

    def add(kind, value):
        if sends and sends[-1][0] == kind:
            if kind == "text":
                sends[-1] = (kind, sends[-1][1] + value)
            else:
                sends[-1][1].append(value)
        else:
            sends.append((kind, value if kind == "text" else [value]))

    i = 0
    while i < len(data):
        rest = data[i:]
        for seq in ("\x1b[A", "\x1b[B", "\x1b[C", "\x1b[D", "\x1b[Z"):
            if rest.startswith(seq):
                add("keys", HERDR_KEYS[seq])
                i += len(seq)
                break
        else:
            ch = data[i]
            if ch in HERDR_KEYS:
                add("keys", HERDR_KEYS[ch])
                i += 1
            elif ch == "\x1b" and i + 1 < len(data) and data[i + 1] == "[":
                # Another escape sequence: pass it through whole.
                end = i + 2
                while end < len(data) and not ("@" <= data[end] <= "~"):
                    end += 1
                add("text", data[i : end + 1])
                i = end + 1
            elif data.startswith("\x1b\r", i):
                # Shift+Enter from the room: a new line in Claude Code.
                add("keys", "alt+enter")
                i += 2
            elif ch == "\x1b" and i + 1 < len(data) and data[i + 1].isprintable():
                add("keys", f"alt+{data[i + 1]}")
                i += 2
            elif ch == "\x1b":
                add("keys", "esc")
                i += 1
            elif "\x01" <= ch <= "\x1a":
                add("keys", f"ctrl+{chr(ord(ch) + 96)}")
                i += 1
            else:
                add("text", ch)
                i += 1
    return sends


async def serve_herdr(ws):
    """Share a Herdr pane with the Herdr TUI, which stays attached.

    Herdr's socket has no output stream. It has snapshots (pane.read, with
    colours when asked for ansi), the pane's size (pane.layout), its agent
    and status (pane.list), and input (pane.send_input, literal text). So the
    screen is polled a few times a second and repainted only when it changed.

    Frames to the page:
      "VROOM size <cols> <rows>\n" then a full repaint of the visible screen
      "VROOM meta {json}" with the agent, its status, and the pane title
    Frames from the page: literal input for the pane.
    """
    query = parse_qs(urlparse(ws.request.path).query)
    wanted = (query.get("pane") or [None])[0]
    pane = wanted
    poke = asyncio.Event()  # input just went in: look again now, not in 150 ms
    incoming = Frames()

    async def pump():
        nonlocal pane
        last_screen = None
        last_meta = None
        size = None
        tick = 0
        while True:
            try:
                if tick % 7 == 0 or size is None:
                    panes = (await herdr_call("pane.list", {}))["panes"]
                    if pane is None or not any(p["pane_id"] == pane for p in panes):
                        pane = wanted if wanted and any(p["pane_id"] == wanted for p in panes) else pick_pane(panes)
                    if pane is None:
                        raise HerdrError("no panes")
                    info = next(p for p in panes if p["pane_id"] == pane)
                    layout = (await herdr_call("pane.layout", {"pane_id": pane}))["layout"]
                    rect = next(p["rect"] for p in layout["panes"] if p["pane_id"] == pane)
                    size = (rect["width"], rect["height"])
                    meta = {
                        "pane": pane,
                        "agent": info.get("agent"),
                        "status": info.get("agent_status"),
                        "title": info.get("terminal_title_stripped"),
                    }
                    if meta != last_meta:
                        last_meta = meta
                        await emit(ws, b"VROOM meta " + json.dumps(meta).encode())
                read = (await herdr_call(
                    "pane.read",
                    {"pane_id": pane, "source": "visible", "format": "ansi", "strip_ansi": False},
                ))["read"]
                text = read["text"].rstrip("\r\n")
                if (size, text) != last_screen:
                    last_screen = (size, text)
                    cols, rows = size
                    await emit(ws, 
                        f"VROOM size {cols} {rows}\n".encode()
                        + b"\x1b[0m\x1b[H\x1b[2J"
                        + text.encode()
                        + b"\x1b[0m"
                    )
            except (OSError, HerdrError, KeyError, StopIteration, json.JSONDecodeError) as error:
                meta = {"pane": pane, "agent": None, "status": "unavailable", "title": str(error)[:80]}
                if meta != last_meta:
                    last_meta = meta
                    await emit(ws, b"VROOM meta " + json.dumps(meta).encode())
                size = None
                await asyncio.sleep(2)
                continue
            tick += 1
            try:
                await asyncio.wait_for(poke.wait(), 0.15)
                await asyncio.sleep(0.03)  # let the program answer the keystroke
            except asyncio.TimeoutError:
                pass
            poke.clear()

    pumping = asyncio.create_task(pump())
    try:
        async for message in ws:
            chunk = message.encode() if isinstance(message, str) else message
            for frame in incoming.feed(chunk):
                if frame.startswith(b"resize ") or pane is None:
                    continue  # the panel follows the pane; it never sizes it
                for kind, value in herdr_inputs(frame.decode("utf-8", "replace")):
                    try:
                        await herdr_call("pane.send_input", {"pane_id": pane, kind: value})
                    except HerdrError as error:
                        print(f"herdr refused {kind} {value if kind == 'keys' else '(text)'}: {error}", flush=True)
                    except OSError:
                        pass
                poke.set()
    except websockets.exceptions.ConnectionClosed:
        return
    except ValueError:
        await ws.close(1009, "frame too large")
    finally:
        pumping.cancel()


async def tmux_sessions():
    proc = await asyncio.create_subprocess_exec(
        "tmux", "list-sessions", "-F", "#{session_name}\t#{session_attached}\t#{session_windows}",
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL,
    )
    out, _ = await proc.communicate()
    sessions = []
    for line in out.decode().splitlines():  # empty when no tmux server runs
        name, attached, windows = line.split("\t")
        sessions.append({"name": name, "attached": int(attached), "windows": int(windows)})
    return sessions


# The catalog's slow half: ssh -G per host and one ssh-keygen per key are
# subprocesses, and the board polls every 5 s. They change slowly, so they
# are recomputed at most every SLOW_TTL seconds; the rest of the catalog
# (tmux, Herdr, iTerm2, windows) stays fresh on every poll.
SLOW_TTL = 30
SLOW = {"at": None, "ssh": None, "keys": None}


async def ssh_and_keys():
    now = asyncio.get_running_loop().time()
    if SLOW["at"] is None or now - SLOW["at"] >= SLOW_TTL:
        hosts = await asyncio.gather(*(ssh_resolved(alias) for alias in ssh_config_hosts()))
        SLOW.update(at=now, ssh=hosts, keys=await ssh_keys(hosts))
    return SLOW["ssh"], SLOW["keys"]


async def serve_catalog(ws):
    """What could be opened as a panel: SSH hosts, tmux sessions, Herdr
    panes, iTerm2 sessions, Mac windows. Also the key cards for the tokonoma.

    One JSON message, then the connection closes. A host that is not running
    is an empty list, not an error.
    """
    try:
        herdr = (await herdr_call("pane.list", {}))["panes"]
    except (OSError, HerdrError, KeyError, json.JSONDecodeError):
        herdr = []
    hosts, keys = await ssh_and_keys()
    await ws.send(json.dumps({
        "ssh": [{k: v for k, v in info.items() if k != "identityfiles"} for info in hosts],
        "keys": keys,
        "tmux": await tmux_sessions(),
        "iterm": await iterm_sessions(),
        "windows": await mac_windows(),
        "herdr": [
            {
                "pane": p["pane_id"],
                "title": p.get("terminal_title_stripped"),
                "agent": p.get("agent"),
                "status": p.get("agent_status"),
                "cwd": p.get("foreground_cwd") or p.get("cwd"),
            }
            for p in herdr
        ],
    }))


async def serve_prefs(ws):
    """Room layout, open panels, themes: kept here, one file per kind of
    device (the label it paired with, e.g. "Quest Browser").

    The page also keeps a copy in the browser, but a browser's storage belongs
    to one address. When the Mac changes networks the headset opens the room
    at a new address with nothing in it; this copy brings the room back.

    On connect the bridge sends {"prefs": {...}}; the page sends the same
    shape whenever something changes, and the bridge keeps the latest.
    """
    import re

    name = re.sub(r"[^a-z0-9]+", "-", ws.vroom_device.lower()).strip("-") or "device"
    path = os.path.join(PREFS_DIR, name + ".json")
    try:
        with open(path) as f:
            stored = json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        stored = {}
    await ws.send(json.dumps({"prefs": stored}))
    try:
        async for message in ws:
            try:
                update = json.loads(message)["prefs"]
            except (TypeError, KeyError, json.JSONDecodeError):
                continue
            if isinstance(update, dict):
                write_private(path, json.dumps(update, indent=1) + "\n")
    except websockets.exceptions.ConnectionClosed:
        pass


async def serve_keylog(ws):
    """Diagnostics from the page, one line each, into this log: key events
    (names and types only, never the characters typed) and the XR session's
    lifecycle."""
    try:
        async for message in ws:
            if isinstance(message, str):
                print(f"diag [{ws.vroom_device}] {message[:160]}", flush=True)
    except websockets.exceptions.ConnectionClosed:
        pass


class Whisper:
    """The speech-to-text worker (whisper_worker.py), started on the first
    dictation and kept for the next. One phrase at a time: the GPU does one
    anyway."""

    def __init__(self):
        self.proc = None
        self.lock = asyncio.Lock()

    async def start(self):
        if self.proc and self.proc.returncode is None:
            return
        uv = shutil.which("uv") or os.path.expanduser("~/.local/bin/uv")
        worker = os.path.join(os.path.dirname(os.path.abspath(__file__)), "whisper_worker.py")
        self.proc = await asyncio.create_subprocess_exec(
            uv, "run", "--quiet", "--python", "3.12", "--with", "mlx-whisper", "python", worker,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
        )
        line = await self.proc.stdout.readline()
        if not line:
            raise RuntimeError("speech worker did not start")
        print("dictation: speech worker ready", flush=True)

    async def transcribe(self, audio: bytes) -> str:
        async with self.lock:
            await self.start()
            self.proc.stdin.write(struct.pack("<I", len(audio)) + audio)
            await self.proc.stdin.drain()
            line = await self.proc.stdout.readline()
            if not line:
                self.proc = None
                raise RuntimeError("speech worker exited")
            return json.loads(line)["text"]


WHISPER = Whisper()
SAMPLE_BYTES = 4  # float32
RATE = 16000
PARTIAL_EVERY = RATE * SAMPLE_BYTES  # re-read the phrase after each new second
MAX_PHRASE = RATE * SAMPLE_BYTES * 28  # Whisper reads 30 s at most


# Punctuation said out loud. Whisper writes the word ("period") and often
# its own punctuation after it; both become the one mark.
SPOKEN = [
    (r"(?:period|full stop)", "."),
    (r"comma", ","),
    (r"question mark", "?"),
    (r"exclamation (?:mark|point)", "!"),
    (r"semicolon", ";"),
    (r"colon", ":"),
]


def clean(text: str) -> str:
    """Dictated text goes to a terminal as typing. No control characters, and
    no line breaks from Whisper. Saying "new line" gives "\n", which the page
    turns into a line break only where that does not send the line (Claude
    Code); Enter stays yours."""
    import re

    text = " ".join("".join(c for c in text if c.isprintable()).split())
    for said, mark in SPOKEN:
        text = re.sub(rf"[,.]?\s*\b{said}\b[.,!?;:]*", mark, text, flags=re.IGNORECASE)
    text = re.sub(r"[,.]?\s*\bnew ?line\b[.,!?;:]*\s*", "\n", text, flags=re.IGNORECASE)
    return text.strip(" ")


async def serve_dictate(ws):
    """Dictation for one panel. The page sends one phrase at a time: binary
    frames of 16 kHz mono float32 audio, then "end" when you pause. Replies
    are JSON: {"partial": ...} while you speak, {"final": ...} at the pause.
    What is said is never logged."""
    phrase = bytearray()
    read_at = 0
    try:
        await ws.send(json.dumps({"state": "loading"}))
        await WHISPER.start()
        await ws.send(json.dumps({"state": "listening"}))
        async for message in ws:
            if isinstance(message, bytes):
                if len(phrase) + len(message) <= MAX_PHRASE:
                    phrase.extend(message)
                # Preview while speaking, if the worker is free; a partial
                # never waits behind another one.
                if len(phrase) - read_at >= PARTIAL_EVERY and not WHISPER.lock.locked():
                    read_at = len(phrase)
                    await ws.send(json.dumps({"partial": clean(await WHISPER.transcribe(bytes(phrase)))}))
            elif message == "end":
                text = clean(await WHISPER.transcribe(bytes(phrase))) if phrase else ""
                phrase.clear()
                read_at = 0
                await ws.send(json.dumps({"final": text}))
    except websockets.exceptions.ConnectionClosed:
        pass
    except RuntimeError as error:
        await ws.close(1011, str(error)[:100])


class ITerm:
    """iTerm2's sessions, through its Python API (iterm_worker.py). One
    worker for every panel and the catalog, started on first use. Screens
    stream in from it; typing goes out to it."""

    def __init__(self):
        self.proc = None
        self.starting = asyncio.Lock()
        self.requests = {}
        self.subs = {}
        self.counter = 0

    async def start(self):
        async with self.starting:
            if self.proc and self.proc.returncode is None:
                return
            uv = shutil.which("uv") or os.path.expanduser("~/.local/bin/uv")
            worker = os.path.join(os.path.dirname(os.path.abspath(__file__)), "iterm_worker.py")
            self.proc = await asyncio.create_subprocess_exec(
                uv, "run", "--quiet", "--python", "3.12", "--with", "iterm2==2.30", "python", worker,
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                limit=1 << 24,  # one line is a whole screen
            )
            line = await self.proc.stdout.readline()
            if not line:
                self.proc = None
                raise RuntimeError("iTerm2 worker did not start (is iTerm2's Python API enabled?)")
            asyncio.create_task(self.read(self.proc))

    async def read(self, proc):
        while True:
            line = await proc.stdout.readline()
            if not line:
                break
            message = json.loads(line)
            if "req" in message:
                future = self.requests.pop(message["req"], None)
                if future and not future.done():
                    future.set_result(message)
            elif message.get("sub") in self.subs:
                self.subs[message["sub"]].put_nowait(message)
        # The worker ended (iTerm2 quit): tell every panel, start afresh next time.
        for queue in self.subs.values():
            queue.put_nowait({"error": "iTerm2 went away"})
        for future in self.requests.values():
            if not future.done():
                future.set_exception(RuntimeError("iTerm2 went away"))
        self.requests.clear()
        if self.proc is proc:
            self.proc = None

    async def tell(self, message):
        await self.start()
        self.proc.stdin.write((json.dumps(message) + "\n").encode())
        await self.proc.stdin.drain()

    async def sessions(self):
        self.counter += 1
        future = asyncio.get_running_loop().create_future()
        self.requests[self.counter] = future
        await self.tell({"op": "list", "req": self.counter})
        return (await asyncio.wait_for(future, 5))["sessions"]

    async def watch(self, session):
        self.counter += 1
        sub = str(self.counter)
        self.subs[sub] = asyncio.Queue()
        await self.tell({"op": "watch", "sub": sub, "session": session})
        return sub, self.subs[sub]

    async def unwatch(self, sub):
        self.subs.pop(sub, None)
        if self.proc and self.proc.returncode is None:
            await self.tell({"op": "unwatch", "sub": sub})


ITERM = ITerm()


async def serve_iterm(ws):
    """Share an iTerm2 session with iTerm2, which stays attached and keeps
    showing it: headset on, type in the room; headset off, keep typing in
    iTerm2. ?session=<iTerm2 session id>.

    Frames to the page, as for Herdr:
      "VROOM size <cols> <rows>\n" then a full repaint of the screen
      "VROOM meta {json}" with the session's title (and Claude's state)
    Frames from the page: input, typed into the session. iTerm2 owns the
    size: resize frames are ignored, except "resize <cols> <rows> zoom" from
    the panel's − and +, which sets the session's size (and its window's).
    """
    query = parse_qs(urlparse(ws.request.path).query)
    session = (query.get("session") or [None])[0]
    if not session:
        await ws.close(1008, "no session")
        return
    incoming = Frames()

    try:
        sub, queue = await ITERM.watch(session)
    except RuntimeError as error:
        await emit(ws, b"VROOM meta " + json.dumps({"status": "unavailable", "title": str(error)[:80]}).encode())
        await ws.close(1011, "iTerm2 unavailable")
        return

    async def pump():
        while True:
            message = await queue.get()
            if "error" in message:
                meta = {"status": "unavailable", "title": message["error"]}
                await emit(ws, b"VROOM meta " + json.dumps(meta).encode())
            elif "meta" in message:
                await emit(ws, b"VROOM meta " + json.dumps(message["meta"]).encode())
            else:
                await emit(ws, f"VROOM size {message['cols']} {message['rows']}\n".encode() + message["screen"].encode())

    pumping = asyncio.create_task(pump())
    try:
        async for message in ws:
            chunk = message.encode() if isinstance(message, str) else message
            for frame in incoming.feed(chunk):
                if frame.startswith(b"resize "):
                    # Only from the panel's − and + (a "zoom" resize): the
                    # panel otherwise follows iTerm2's size, never sets it.
                    words = frame.decode(errors="replace").split()
                    if len(words) == 4 and words[3] == "zoom" and words[1].isdigit() and words[2].isdigit():
                        await ITERM.tell({"op": "resize", "session": session, "cols": int(words[1]), "rows": int(words[2])})
                    continue
                await ITERM.tell({"op": "send", "session": session, "text": frame.decode("utf-8", "replace")})
    except websockets.exceptions.ConnectionClosed:
        pass
    except ValueError:
        await ws.close(1009, "frame too large")
    finally:
        pumping.cancel()
        await ITERM.unwatch(sub)


async def iterm_sessions():
    """For the catalog: iTerm2's sessions, or none if iTerm2 is not there."""
    try:
        return await ITERM.sessions()
    except (RuntimeError, asyncio.TimeoutError, OSError):
        return []


async def chrome_json(path, method="GET"):
    """Chrome's DevTools HTTP endpoints (/json/...), on its debug port."""
    import urllib.request

    def fetch():
        request = urllib.request.Request(f"http://127.0.0.1:{CHROME_DEBUG_PORT}{path}", method=method)
        with urllib.request.urlopen(request, timeout=3) as response:
            return json.loads(response.read())

    return await asyncio.to_thread(fetch)


CHROME_STARTING = asyncio.Lock()


async def ensure_chrome():
    """The room's Chrome, started if it is not running: a window of its own on
    the Mac, with a profile of its own (not yours), listening for DevTools on
    this Mac only.
    Started in its own session so it outlives a bridge restart; the next
    bridge finds it on the port."""
    async with CHROME_STARTING:
        try:
            return await chrome_json("/json/version")
        except OSError:
            pass
        os.makedirs(CHROME_PROFILE, mode=0o700, exist_ok=True)
        headless = ["--headless=new"] if os.environ.get("VROOM_BROWSER_HEADLESS") else []
        await asyncio.create_subprocess_exec(
            CHROME,
            *headless,
            f"--remote-debugging-port={CHROME_DEBUG_PORT}",
            "--remote-debugging-address=127.0.0.1",
            f"--user-data-dir={CHROME_PROFILE}",
            "--no-first-run",
            "--no-default-browser-check",
            f"--window-size={BROWSER_VIEW[0]},{BROWSER_VIEW[1]}",
            BROWSER_HOME,
            stdout=asyncio.subprocess.DEVNULL,
            stderr=asyncio.subprocess.DEVNULL,
            start_new_session=True,
        )
        for _ in range(50):
            await asyncio.sleep(0.2)
            try:
                return await chrome_json("/json/version")
            except OSError:
                continue
        raise RuntimeError("Chrome did not start")


# Keys the room sends as terminal bytes, as Chrome key events.
BROWSER_KEYS = {
    "\r": ("Enter", 13),
    "\x7f": ("Backspace", 8),
    "\x08": ("Backspace", 8),
    "\t": ("Tab", 9),
    "\x1b": ("Escape", 27),
    "\x1b[A": ("ArrowUp", 38),
    "\x1b[B": ("ArrowDown", 40),
    "\x1b[C": ("ArrowRight", 39),
    "\x1b[D": ("ArrowLeft", 37),
    "\x1b[3~": ("Delete", 46),
    "\x1b[H": ("Home", 36),
    "\x1b[F": ("End", 35),
    "\x1b[5~": ("PageUp", 33),
    "\x1b[6~": ("PageDown", 34),
}


def browser_inputs(text):
    """Split typing into ("text", str) runs and ("key", (name, code)) presses."""
    out = []
    i = 0
    while i < len(text):
        for seq in sorted(BROWSER_KEYS, key=len, reverse=True):
            if text.startswith(seq, i):
                out.append(("key", BROWSER_KEYS[seq]))
                i += len(seq)
                break
        else:
            ch = text[i]
            if ch >= " ":
                if out and out[-1][0] == "text":
                    out[-1] = ("text", out[-1][1] + ch)
                else:
                    out.append(("text", ch))
            i += 1  # other control characters mean nothing to a page
    return out


async def serve_browser(ws):
    """The room's browser, as a panel: Chrome's screen streamed in, pointing
    and typing sent back, through the DevTools protocol.

    To the page: binary messages are JPEG frames of the screen; text
    messages are JSON: {"viewport": [w, h]}, {"url": ..., "title": ...}.
    From the page, JSON: {"type": "mouse", "event": "mousePressed" |
    "mouseReleased" | "mouseMoved", "x", "y"}, {"type": "wheel", "x", "y",
    "dy"}, {"type": "input", "text": terminal-style bytes}, {"type":
    "navigate", "url"}, {"type": "back" | "forward" | "reload"}.

    The first page tab is the one shown; a harness driving the same Chrome
    (chrome-devtools-mcp --browser-url) drives that tab too, so you watch it.
    """
    try:
        await ensure_chrome()
        pages = [t for t in await chrome_json("/json/list") if t.get("type") == "page"]
        target = pages[0] if pages else await chrome_json(f"/json/new?{BROWSER_HOME}", method="PUT")
    except (OSError, RuntimeError, json.JSONDecodeError) as error:
        await ws.close(1011, f"browser unavailable: {error}"[:100])
        return

    async with websockets.connect(target["webSocketDebuggerUrl"], max_size=None) as cdp:
        ids = iter(range(1, 1 << 30))

        asking_title = set()

        async def call(method, params=None):
            number = next(ids)
            await cdp.send(json.dumps({"id": number, "method": method, "params": params or {}}))
            return number

        width, height = BROWSER_VIEW
        await call("Page.enable")
        await call("Emulation.setDeviceMetricsOverride", {"width": width, "height": height, "deviceScaleFactor": 1, "mobile": False})
        await call("Page.startScreencast", {"format": "jpeg", "quality": 85, "maxWidth": width, "maxHeight": height})
        await ws.send(json.dumps({"viewport": [width, height], "url": target.get("url"), "title": target.get("title")}))

        async def from_chrome():
            async for message in cdp:
                event = json.loads(message)
                method = event.get("method")
                if method == "Page.screencastFrame":
                    params = event["params"]
                    await ws.send(base64.b64decode(params["data"]))
                    await call("Page.screencastFrameAck", {"sessionId": params["sessionId"]})
                elif method == "Page.frameNavigated" and not event["params"]["frame"].get("parentId"):
                    frame = event["params"]["frame"]
                    await ws.send(json.dumps({"url": frame.get("url")}))
                elif method == "Page.loadEventFired":
                    asking_title.add(await call("Runtime.evaluate", {"expression": "document.title"}))
                elif event.get("id") in asking_title:
                    asking_title.discard(event["id"])
                    value = event.get("result", {}).get("result", {}).get("value")
                    if isinstance(value, str):
                        await ws.send(json.dumps({"title": value}))

        pumping = asyncio.create_task(from_chrome())
        pressed = False
        try:
            async for message in ws:
                try:
                    request = json.loads(message)
                except (TypeError, json.JSONDecodeError):
                    continue
                kind = request.get("type")
                if kind == "mouse":
                    event = request["event"]
                    pressed = event == "mousePressed" or (pressed and event != "mouseReleased")
                    await call("Input.dispatchMouseEvent", {
                        "type": event,
                        "x": request["x"],
                        "y": request["y"],
                        "button": "left" if event != "mouseMoved" or pressed else "none",
                        "buttons": 1 if pressed else 0,
                        "clickCount": 1 if event != "mouseMoved" else 0,
                    })
                elif kind == "wheel":
                    await call("Input.dispatchMouseEvent", {
                        "type": "mouseWheel", "x": request["x"], "y": request["y"], "deltaX": 0, "deltaY": request["dy"],
                    })
                elif kind == "input":
                    for what, value in browser_inputs(str(request.get("text", ""))):
                        if what == "text":
                            await call("Input.insertText", {"text": value})
                        else:
                            name, code = value
                            for phase in ("rawKeyDown", "keyUp"):
                                params = {"type": phase, "key": name, "code": name, "windowsVirtualKeyCode": code}
                                if phase == "rawKeyDown" and name == "Enter":
                                    await call("Input.dispatchKeyEvent", {**params, "type": "keyDown", "text": "\r"})
                                    continue
                                await call("Input.dispatchKeyEvent", params)
                elif kind == "navigate":
                    url = str(request.get("url", "")).strip()
                    if url and "://" not in url:
                        url = ("https://" + url) if "." in url and " " not in url else BROWSER_SEARCH + urllib_quote(url)
                    if url.startswith(("http://", "https://")):
                        await call("Page.navigate", {"url": url})
                elif kind in ("back", "forward"):
                    await call("Runtime.evaluate", {"expression": f"history.{kind}()"})
                elif kind == "reload":
                    await call("Page.reload")
        except websockets.exceptions.ConnectionClosed:
            pass
        finally:
            pumping.cancel()
            try:
                await call("Page.stopScreencast")
            except websockets.exceptions.ConnectionClosed:
                pass


def urllib_quote(text):
    from urllib.parse import quote_plus

    return quote_plus(text)


async def windows_message(reader):
    """One message from the windows service: (tag, body)."""
    header = await reader.readexactly(4)
    body = await reader.readexactly(struct.unpack(">I", header)[0])
    return body[:1], body[1:]


async def mac_windows():
    """For the catalog: the windows on the Mac's screen, or none if the
    windows service is not running or has no Screen Recording permission."""
    try:
        reader, writer = await asyncio.wait_for(asyncio.open_unix_connection(WINDOWS_SOCKET), 2)
    except (OSError, asyncio.TimeoutError):
        return []
    try:
        writer.write(b"list\n")
        await writer.drain()
        _, body = await asyncio.wait_for(windows_message(reader), 5)
        reply = json.loads(body)
        if "error" in reply:
            # Usually a missing permission; said once per change, not every 5 s.
            if reply["error"] != getattr(mac_windows, "said", None):
                mac_windows.said = reply["error"]
                print(f"windows: list failed: {reply['error'][:200]}", flush=True)
            return []
        return reply.get("windows", [])
    except (OSError, asyncio.TimeoutError, asyncio.IncompleteReadError, json.JSONDecodeError):
        return []
    finally:
        writer.close()


async def serve_window(ws):
    """A Mac window as a panel: the window streamed in as JPEG frames
    whenever it changes, pointing and typing sent back. ?id=<window id>.
    The same protocol as the browser panel (serve_browser), so the room uses
    the same panel. The windows service does the capture and the input.
    """
    query = parse_qs(urlparse(ws.request.path).query)
    window = (query.get("id") or [""])[0]
    if not window.isdigit():
        await ws.close(1008, "no such window")
        return
    try:
        reader, writer = await asyncio.open_unix_connection(WINDOWS_SOCKET)
    except OSError:
        await ws.close(1011, "windows service not running")
        return
    writer.write(f"stream {window}\n".encode())
    await writer.drain()

    async def frames():
        while True:
            try:
                tag, body = await windows_message(reader)
            except (asyncio.IncompleteReadError, OSError):
                await ws.close(1011, "window closed")
                return
            if tag == b"J":
                await ws.send(body)
            elif tag == b"M":
                await ws.send(body.decode())

    pumping = asyncio.create_task(frames())
    try:
        async for message in ws:
            try:
                request = json.loads(message)
            except (TypeError, json.JSONDecodeError):
                continue
            if request.get("type") in ("mouse", "wheel", "input"):
                writer.write((json.dumps(request) + "\n").encode())
                await writer.drain()
    except (websockets.exceptions.ConnectionClosed, ConnectionResetError, BrokenPipeError):
        pass
    finally:
        pumping.cancel()
        writer.close()


# Every socket the bridge serves: handler, port, serve() options, whether it
# needs a paired key, and whether an open connection keeps the display awake.
SOCKETS = [
    (serve, PORT, {}, True, True),
    (serve_tmux, TMUX_PORT, {}, True, True),
    (serve_herdr, HERDR_PORT, {"max_size": None}, True, True),
    (serve_catalog, CATALOG_PORT, {}, True, False),
    (serve_ssh, SSH_PORT, {}, True, True),
    (serve_pair, PAIR_PORT, {"max_size": 4096}, False, False),
    (serve_prefs, PREFS_PORT, {"max_size": 1 << 20}, True, True),
    (serve_keylog, KEYLOG_PORT, {"max_size": 4096}, True, False),
    (serve_dictate, DICTATE_PORT, {"max_size": 1 << 20}, True, False),
    (serve_iterm, ITERM_PORT, {}, True, True),
    (serve_browser, BROWSER_PORT, {"max_size": 1 << 16}, True, True),
    (serve_window, WINDOW_PORT, {"max_size": 1 << 16}, True, True),
    (serve_keys, KEYS_PORT, {"max_size": 4096}, True, False),
]


async def main():
    async with contextlib.AsyncExitStack() as stack:
        for handler, port, options, needs_key, lasting in SOCKETS:
            wired = authorized(handler, lasting) if needs_key else handler
            if needs_key:
                options = {**options, "select_subprotocol": select_subprotocol}
            server = await websockets.serve(wired, "127.0.0.1", port, **options)
            stack.push_async_exit(server)
        print(f"pty on ws://127.0.0.1:{PORT}", flush=True)
        print(f"tmux on ws://127.0.0.1:{TMUX_PORT} (?session=, default {TMUX_SESSION})", flush=True)
        print(f"herdr on ws://127.0.0.1:{HERDR_PORT} (?pane=)", flush=True)
        print(f"catalog on ws://127.0.0.1:{CATALOG_PORT}", flush=True)
        print(f"ssh on ws://127.0.0.1:{SSH_PORT} (?host=, aliases from ~/.ssh/config)", flush=True)
        print(f"pairing on ws://127.0.0.1:{PAIR_PORT}; paired browsers in {DEVICES_FILE}", flush=True)
        print(f"prefs on ws://127.0.0.1:{PREFS_PORT}, kept in {PREFS_DIR}", flush=True)
        print(f"dictation on ws://127.0.0.1:{DICTATE_PORT}", flush=True)
        print(f"iterm on ws://127.0.0.1:{ITERM_PORT} (?session=, shared with iTerm2)", flush=True)
        print(f"browser on ws://127.0.0.1:{BROWSER_PORT}; its Chrome on http://127.0.0.1:{CHROME_DEBUG_PORT}", flush=True)
        print(f"windows on ws://127.0.0.1:{WINDOW_PORT} (?id=, Mac windows)", flush=True)
        await asyncio.Future()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        sys.exit(0)
