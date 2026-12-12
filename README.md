# VROOM

**Virtual Room of Operators, Objects & Machines.**

A VR room for the machines you already SSH into. Put the headset on and the same shells, notes, and paste clips are in front of you. Take it off and they are still there.

- **Operators** — shells and the CLI apps inside them (Claude Code, OpenCode, and the rest).
- **Objects** — floating notes, documents, key cards, and clipboard clips.
- **Machines** — the VMs those shells are attached to.

## What it is

One local bridge on this Mac. A WebXR room in the browser (desktop Chrome, or a Quest browser pointed at the same bridge).

The headset never opens TCP, never sees a private key, and never owns a PTY. It gets a WebSocket. The bridge owns SSH, the agent socket, and any attach to a session that already exists.

| Thing in the room | What it actually is |
|---|---|
| Terminal panel | An xterm canvas, textured onto a plane, fed by a PTY stream |
| Key card | Fingerprint, comment, algorithm, and which host it unlocks. Not the key bytes. |
| Note / document | A floating text panel, local to the bridge |
| Clipboard clip | A labeled blob. Click sends it as **bracketed paste** (`ESC[200~` … `ESC[201~`) so a multi-line clip does not execute line by line |
| App preview | A Chromium on the Mac, streamed onto a plane. Not an iframe. |

## Stack

| Layer | Library | Why |
|---|---|---|
| Room, hands, panels | `@react-three/fiber` + `@react-three/xr` | Same scene on the desktop and in a headset |
| Terminal | `@xterm/xterm` (+ fit, webgl) | Do not write a VT parser |
| Labels, notes, clips | `troika-three-text` | Canvas text goes soft at arm's length |
| SSH | system `ssh` in a PTY, in the bridge | Your config, agent, and known_hosts, unchanged. Browsers cannot open TCP. |
| Existing iTerm2 sessions | iTerm2 Python API | Read the screen, type into the session, leave iTerm2 attached (built: see iTerm2 sessions) |
| tmux panes | tmux 3.7 control / `pipe-pane` | Two clients, one pane, raw bytes |
| Herdr panes | Herdr socket API (`~/.config/herdr/herdr.sock`) | Observe and type while the Herdr TUI stays attached |
| App preview | Chrome DevTools Protocol, Chromium on the bridge | Frames and input. The headset never loads the origin. |

## Same sessions as iTerm2

iTerm2 already keeps jobs alive across a crash or an upgrade. Each session's PTY master is held by a long-lived `iTermServer` process, not by the GUI. On this machine that process is `iTermServer-3.7.0beta9`, listening on:

```
~/Library/Application Support/iTerm2/iterm2-daemon-1.socket
```

The GUI finds that server on launch and reattaches. Cmd-Q kills the jobs. A reboot kills them too; only the saved window contents come back. ([Session Restoration](https://iterm2.com/documentation-restoration.html))

That socket is **not** a second viewport. Its protocol (`iTermMultiServerProtocol`) is three client calls — handshake, launch, wait — plus server reports of children and terminations. Launch hands the new client **one** PTY master fd. There is no broadcast, and no second reader. A client that attaches to an orphan takes the session. That is how iTerm2 restores itself. It is a handoff, not a share. Speaking it from the bridge would also pin Vroom to an undocumented, versioned protocol (`iTermServer-3.7.0beta9` today). Skip it.

What we want is both UIs live at once: headset on, type in the room, iTerm2 still shows the same shell; headset off, keep typing in iTerm2. Nothing closed, nothing stolen.

The supported way in is the [Python API](https://iterm2.com/python-api/session.html), on `ws://localhost:1912`:

- `get_screen_streamer()` streams screen updates while the GUI stays attached.
- `async_get_contents()` can read scrollback.
- `async_send_text()` injects keystrokes, including a bracketed paste.
- `async_inject()` is the wrong call for paste. It writes to the **output** side, as if the program printed it.

Cost of that path: Vroom renders iTerm2's screen cells, it does not own the byte stream. A cell stream is lossy next to a raw PTY (no replay of the exact escape sequence, update batching, the mutable region vs scrollback). It is the correct trade for "I did not close your iTerm2."

New sessions that did not start in iTerm2 are different. The bridge opens those itself (`ssh2`, or a local PTY) and is the only owner. iTerm2 does not see them unless we later hand them to tmux.

tmux is the other simultaneous path, and the clean one when a session was started inside it. See below. Vroom should detect a tmux pane and prefer that over the cell API. It should not require tmux for the sessions already sitting in iTerm2.

## tmux

tmux is the one backend that was built for two clients on one pane. This machine has tmux 3.7c. No server is running until a session starts; the socket will be `/private/tmp/tmux-501/default`.

Two ways in, both leave the existing client attached:

- **Control mode** (`tmux -C attach-session -t <name>`). A second client. The server pushes output as `%output` lines and accepts `send-keys` back. Scrollback comes from `capture-pane -e -p -S -`. This is the one to build. It is a protocol, not a screen scrape.
- **`pipe-pane -O`** tees the pane's output to a fifo the bridge reads. Input still goes through `send-keys` or `tmux load-buffer -w` plus `paste-buffer -p` (tmux's own bracketed paste). Useful as a fallback if control mode fights us. It does not replay history; capture-pane does.

An iTerm2 session that is already inside tmux should be opened this way, not through the Python API. Raw bytes beat cells. A session that is not in tmux stays on the cell API. Vroom does not wrap someone's running shell in tmux out from under them.

## Herdr

Herdr is the third session host, and it is already running here. Server pid is the long-lived one (`herdr server`); the TUI is a client of it. Socket:

```
~/.config/herdr/herdr.sock
```

Protocol is newline-delimited JSON, currently protocol 22 (`herdr api schema`). Same rule as iTerm2: use the documented control API, not the binary attach. ([Socket API](https://herdr.dev/docs/socket-api/))

- `pane.list`, `pane.get`, `agent.list` — what is running, including agent state (working, idle, blocked, done). That state belongs on the panel, not just in the Herdr sidebar.
- `pane.read` — a snapshot. Sources include `visible`, `recent`, `recent-unwrapped`. Not a byte stream.
- `pane.send_text`, `pane.send_keys`, `pane.send_input` — input, while the TUI stays attached.
- `events.subscribe` — live events, so the room updates when an agent blocks instead of polling.

`pane.graphics.stream` is not a terminal feed. It is how a plugin draws image frames **onto** a pane. Do not use it to read one.

The numbered binary protocol (direct terminal attach, live handoff) is same-install and exclusive. Attaching that way takes the pane. Skip it, same as `iterm2-daemon-1.socket`.

Herdr's own remote path (`herdr --remote <ssh-target>`) is how a pane on another machine shows up in the local server. Vroom talks to the local socket only. Herdr does the SSH.

## Backends, in order

A panel asks what it is attached to, then picks the richest stream that does not steal the session:

1. **tmux** — raw bytes, two clients. Best.
2. **Herdr socket** — snapshots plus events plus input. TUI stays up. Agent state for free.
3. **iTerm2 Python API** — cells plus input. GUI stays up.
4. **Bridge-owned** — `ssh2` or a local PTY. Only when nothing else already owns the session.

Discovery is the bridge's job: tmux socket, `herdr.sock`, iTerm2 API on `:1912`. A shell that exists in two places (an iTerm2 window whose process is tmux) is shown once, as tmux.

## App previews

A preview of the app being built is a panel in the same room. It does not require a native app.

A WebXR page cannot embed a browser. Immersive WebXR gets one [DOM overlay](https://github.com/immersive-web/dom-overlays/blob/master/explainer.md), a flat HUD, not a panel you place on the table. An iframe's pixels cannot be copied onto a WebGL texture. Cross-origin, that is forbidden. Same-origin, the browser still will not give them to you. Rasterizing the DOM with something like html2canvas is a screenshot of a screenshot, and it is not the page.

So the preview runs on the Mac, next to the bridge, where `*.local` certs and the dev ports already work. A headless Chromium loads the app. [CDP `Page.startScreencast`](https://chromedevtools.github.io/devtools-protocol/tot/Page/) sends JPEG frames. The panel is a texture. A click is a UV coordinate mapped back through `Input.dispatchMouseEvent`. Keys go the same way, and only while that panel is the one you are typing into.

That is good enough to watch a UI being built and to click through it. It is not a browser: no extensions, no devtools, no second WebGL app running at full rate inside the panel. Frame latency on the local network is fine for a preview and wrong for a game.

One Chromium, one browser context per preview, so a harness told to click does not wander into another project's tab. The target is named after the panel. Contexts do not share cookies. Close the context when the panel closes.

A native shell (a real webview composited by Quest or visionOS) is the upgrade if a preview has to be a browser. It is not the way to get the first preview on the wall.

### The harness drives the same browser

The preview Chromium is launched with a remote-debugging port on `127.0.0.1` and its own user-data-dir. It is not your daily Chrome.

A harness running on this Mac points `chrome-devtools-mcp` at that port:

```
chrome-devtools-mcp --browser-url=http://127.0.0.1:9222
```

Same browser, two clients. The room gets the screencast. The harness gets the MCP tools it already has (navigate, click, snapshot, screenshot). Do not use `--autoConnect`. That attaches to the Chrome you are reading mail in. ([Connect to a running browser](https://developer.chrome.com/blog/chrome-devtools-mcp-debug-your-browser-session))

A harness inside an SSH session does not get that port. CDP is full control of the browser, including any logged-in preview. Forwarding `9222` into a VM hands the VM the Mac's browser. Browser control stays a local-harness feature. The remote harness still gets the screenshot button, because the bridge already has the SSH channel.

VR clicks and MCP clicks write to the same page. Last write wins. The room does not lock the harness out, and the harness does not lock you out.

### Sending the page to a harness

The hint in the prompt (`Image in clipboard · ⌃V to paste`) is Claude Code polling the macOS pasteboard. The binary checks `NSPasteboard` for `public.png`. Control+V (the byte `0x16`, not Cmd+V) is what makes it read that image and attach it. Cmd+V is the terminal's text paste, which is why it does nothing. The hint id in the binary is `clipboard-image-hint`.

The button latches onto that. It does not invent a second way in.

1. `Page.captureScreenshot` takes a PNG of the viewport on the panel. Not the JPEG screencast frame.
2. The bridge writes that PNG to the pasteboard as `public.png` and as `com.apple.pboard.type.PNGf`. Chromium copies land as `public.png` only, and Claude Code has missed that type before. Write both.
3. Every local Claude Code polls the same pasteboard, so the hint lights in each of them, including the one on the panel. That is how a real screenshot already behaves. The button names its target terminal anyway.
4. The button's second press sends `0x16` into that terminal only. iTerm2, tmux (`send-keys C-v`), and Herdr (`pane.send_keys`) all deliver that byte. Claude Code does the attach. A physical Control+V still works, because it is the same key.

One press to arm, so the hint is visible. Second press to paste. Replacing the pasteboard is what a screenshot already does. Do not restore the previous contents out from under the paste.

This only works when Claude Code is running on this Mac. It reads this Mac's pasteboard even from inside tmux. A Claude Code reached over SSH cannot see it. The binary says so itself: `No image found in clipboard. You're SSH'd; try scp?` For those sessions the button does what that message asks. SFTP the PNG down the connection the bridge already owns, into that machine's `~/.vroom/shots/`, and insert the remote path. Never the Mac path. Never while a command is running.

## Spike

The first thing that runs is `room/`: a floor, one panel, a hit counter. No SSH, no bridge.

```
cd room && npm run dev
```

Headset, same Wi-Fi: `https://<this Mac's LAN address>:4747/`

The certificate is reissued for whatever IPv4 addresses the Mac has when the server starts. A network change means restarting `npm run dev`.

Port **4747**, not 5173. PlantMate's dashboard already binds 5173, and on this Mac the IPv4 socket wins, so a second Vite on 5173 is reachable only over IPv6. The headset then gets `ERR_CONNECTION_CLOSED`. The macOS firewall allows incoming Node by binary path. The allowed one must be the Node that is actually running (`/opt/homebrew/Cellar/node/26.8.2/bin/node` as of 2026-09-21). An older allowed Node does not cover a newer one.

Validated 2026-09-21 on the headset: the page loads, the panel takes clicks, the counter moves. A local zsh paints on the panel and takes typed input.

Do not enable `offerSession`, plane detection, or mesh detection. Quest Browser treats those as a reason to open the cameras, and the room becomes passthrough.

### Panels

Each panel has a title bar (with **keys**, the theme, and ×) and a corner grip.

- **Move:** grab the title bar with a controller, a hand pinch, or the mouse on the desktop page. It turns around the vertical axis only, so panels stay upright.
- **Resize:** drag the corner grip. The panel keeps its shape and its rows and columns; the text just gets bigger or smaller (35%–300%).
- **Theme:** pinch the theme name to cycle Vroom, Tokyo Night, Dracula, Gruvbox, Solarized.
- **Text size:** Cmd+ / Cmd- / Cmd0 (or Ctrl) on the focused panel. On a local shell or SSH panel the bridge owns the terminal size, so this changes rows and columns (80×24 at the start, steps of 15%) and the panel stays the same size. On a tmux or Herdr panel the size belongs to every attached client (iTerm2, the Herdr TUI), so the panel is scaled instead.
- **keys** shows or hides Vroom's own terminal keyboard (below) and gives that panel the keys. A physical keyboard needs nothing: pinch a panel and type.
- Grabbing or pinching a panel gives it the keyboard. The focus goes to a hidden, non-editable element: the Quest opens its own on-screen keyboard for anything editable, whatever `inputmode` says, and that keyboard also cancels a grab mid-drag.
- While a grab is in progress an invisible surface sits behind the handle, so a fast controller swing does not drop the drag.

Keys the page cannot translate show on the focused panel's title bar for a few seconds (`key … · code … · keyCode`). Quest Browser sometimes reports `key` as `Unidentified`; the page falls back to `code`, then `keyCode`.

Sharpness: cells are drawn at 14×27 px (23 px Menlo), textures use the GPU's maximum anisotropic filtering, and the session asks for full framebuffer resolution with fixed foveation off (`frameBufferScaling: 'high'`, `foveation: 0`).

In the headset each panel is a **WebXR quad layer** (`XRLayer`, `quality: 'text-optimized'`): the compositor draws it straight to the display, so the text is resampled once instead of twice (page into the scene, then the scene for the lenses). The terminal canvas is blitted into the layer 1:1 each frame, as raw sRGB bytes. In the 3D scene the panel is a depth-only cutout, so things in front of it still hide it. Where layers are not available (desktop page, emulator) panels stay textured meshes. `?layers=off` forces the mesh panels in the headset too, for comparison. The emulator cannot test layers: its polyfill lacks what three.js needs for a layered session.

Layout and theme are saved per panel in the browser's `localStorage`, so the headset and the desktop page each keep their own. **Reset layout** (next to Enter VR) puts every panel back to its default place and size and keeps the themes.

Mouse, controllers, and hands all go through one pointer system (`<PointerEvents />` with `events={noEvents}` on the canvas). With R3F's default events, a mouse could click a panel but not drag it.

### Terminal keyboard

A keyboard drawn in the room (`room/src/TermKeyboard.tsx`), for when there is no physical one. It sits below the panels, tipped toward you like a laptop keyboard. Grab its handle bar to move it and turn it any way (both remembered), × to hide it, or **keys** on any panel's title bar to toggle it. While it is up, the physical keyboard's see-through window is off.

- Top strip: Esc, ^C, ^D, ^Z, ^L, ^R, ^A, ^E, ^U, ^W, PgUp, PgDn, Home, End.
- A full US layout with backtick and tilde, Backspace, Enter, Tab (Shift+Tab sends back-tab), Del, and arrows.
- Shift+⏎ (and Shift+Enter on a physical keyboard) is a new line in Claude Code without sending: it goes as Alt+Enter (ESC CR), which Claude Code reads that way in any terminal.
- Shift, Ctrl, Alt are one-shot: tap one, then the key. Double-tap to lock it; tap again to release. The handle bar shows what is active.
- Press keys with a fingertip (a key goes down on contact, within 1.5 cm), or point and pinch with a controller. It types into the focused panel exactly like a physical keyboard.
- Every row is the same width and starts at the same edge, so keys line up in columns: ↓ under ↑, → under Del.

The Quest's own on-screen keyboard is not used anywhere: it has no Esc, Ctrl, or arrows, and it covers the room.

### iTerm2 sessions

Every session open in iTerm2 is on the Sessions board, in its own column, Claude Code sessions first (working, then idle). Pinch one to open it as a panel. iTerm2 stays attached and keeps showing it: type in the room with the headset on, keep typing in iTerm2 with it off. Nothing is moved, closed, or taken over.

It goes through iTerm2's Python API (enabled in iTerm2's settings: General › Magic › Enable Python API). The bridge runs `room/pty/iterm_worker.py` (with `uv run --with iterm2`), one worker for every panel and the board, started on first use. It lists sessions with their tty, job, and command line; streams a session's screen cells whenever they change (at most 30 redraws a second), redrawn for the panel as a full screen of ANSI, as for Herdr; and types what the panel sends with `async_send_text`. Endpoint: `/iterm?session=<iTerm2 session id>` (port 4757). iTerm2 owns the size: the panel follows it.

Claude Code is recognised by `claude` in the command line (its process name is its version number). Its tab title carries its state, a spinner while working and ✳ while waiting for you, which becomes the panel's status badge, like a Herdr pane's.

A screen of cells is not the program's output: exact escape sequences are not replayed, and a fast burst becomes one redraw. Cells nothing was written to come back as NUL and are sent as spaces.

### Browser panel

**browser** on the Sessions board opens the room's browser (`room/src/BrowserPanel.tsx`): a Chrome on the Mac that the bridge starts on first use (`serve_browser`, port 4758), in a window of its own with a profile of its own (`~/.config/vroom/browser`), not your everyday Chrome. Its DevTools port is on this Mac only: `http://127.0.0.1:9223`.

- The panel shows the page live: Chrome streams JPEG frames of it (`Page.startScreencast`) whenever it changes, 1280 × 800 CSS pixels at 1 mm a pixel.
- Point and pinch to click; with the panel focused, the keyboard (physical or the room's) types into the page.
- Title bar: **back**, **reload**, **url** (type an address, or words to search DuckDuckGo; Enter to go, Esc to cancel), **up** / **down** to scroll, ×.
- A harness can drive the same browser: `chrome-devtools-mcp --browser-url=http://127.0.0.1:9223`. The panel shows the first tab, which is the one such a harness uses by default, so you watch it work.

Chrome runs as a visible window by default: Google and DuckDuckGo put a headless Chrome behind bot checks. `VROOM_BROWSER_HEADLESS=1` in the bridge's environment hides it anyway. `VROOM_BROWSER_HOME` and `VROOM_BROWSER_SEARCH` change the start page and the search.

### Mac windows

**windows** on the Sessions board lists the windows on the Mac's screen (app and title); pinch one to bring it into the room as a panel, **sessions** to go back. The panel is the browser panel's: the window streamed in whenever it changes, pinch to click, the keyboard types into it, **scroll up** / **scroll down** to scroll it (a pinch-drag selects or drags, as with a mouse, it does not scroll). Clicks, scrolls and keys are sent to the window's app directly, addressed to that window, not through the screen: the window need not be in front (macOS keeps the app you last used in front, and a background program cannot bring another forward), and the Mac's pointer does not move.

The capture and the input are `vroom-windows` (`room/pty/windows/main.swift`, ScreenCaptureKit and CGEvent), a service of its own, not part of the bridge: macOS asks for Screen Recording and Accessibility for the program that is doing it, and asked of the bridge it would be the bridge's Python, and with it every Python script. The bridge talks to it on `~/.config/vroom/windows.sock` (this user only; `serve_window`, port 4759).

```
room/pty/windows/build.sh     # builds room/pty/vroom-windows
cp room/launchd/io.devhost.vroom.windows.plist ~/Library/LaunchAgents/
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/io.devhost.vroom.windows.plist
launchctl kickstart -k gui/$(id -u)/io.devhost.vroom.windows   # after a rebuild
```

A Mac window needs the Mac awake and unlocked: a sleeping display draws nothing, and a locked Mac shares no windows (the panel's title says "the Mac is locked"). So while the room is open (its prefs connection, or any panel), the bridge runs `caffeinate -d` to keep the display awake, and stops two minutes after the room closes; `VROOM_KEEP_AWAKE=0` in the bridge's environment turns that off. If the Mac locked before the room opened, unlock it once. If a window has not drawn a second after its panel opens (some apps stop drawing covered windows), it is asked to come forward; macOS may decline while you use another app on the Mac.

Then in System Settings › Privacy & Security, add `room/pty/vroom-windows` to **Screen & System Audio Recording** and to **Accessibility**. `build.sh` signs it with "VROOM Code Signing", a self-signed code-signing identity in the login keychain, so macOS keeps both permissions across rebuilds (signed ad hoc, every rebuild would be a new program to macOS). Without that identity it signs ad hoc and says so.

### Dictation

**mic** on a panel's title bar dictates into that panel; pinch **stop** to end. What you say is typed there phrase by phrase, each time you pause; Enter is never pressed, and line breaks become spaces. While you speak, the title bar previews the words so far.

Say punctuation to type it: "period" (or "full stop"), "comma", "question mark", "exclamation mark", "colon", "semicolon". Say "new line" for a line break: in a Claude Code panel it is a line feed (Ctrl+J), which Claude Code takes as a new line in its prompt without sending it; anywhere else it is a space, because in a shell a line feed runs the line.

Whisper is told which words to expect (Claude Code, tmux, Herdr, VROOM, project names, and so on), so they come out spelled right. Add your own to `~/.config/vroom/dictation-words.txt`, one per line; it is read for every phrase.

The page records the headset microphone (`room/src/dictate.ts`), cuts it into phrases at pauses (800 ms of quiet), and sends only the phrases, as 16 kHz audio, to the bridge's `/dictate` (port 4756). The bridge passes them to `room/pty/whisper_worker.py`, which runs Whisper large-v3-turbo with MLX on this Mac (started with `uv run --with mlx-whisper`, kept running once started). Nothing leaves the Mac, and nothing said is logged. The first dictation after the bridge starts takes a few seconds while the model loads; then a phrase comes back in under a second. One panel dictates at a time.

### Panel controls

Each panel has a number, in a circle at the start of its title: **Cmd+1**, **Cmd+2**, … (or Option+number) give that panel the keys. Panels are numbered in the order they were opened.

The title bar shows the session and its state, on a tab of its own; the buttons float beside it (pills, and round × − +). The rest appears when a ray or a fingertip points at the title row (not the terminal), and hides again shortly after it leaves: **mic**, **−** and **+** (text size: for a local shell or SSH that changes rows and columns; for an iTerm2 session it changes the session's rows and columns, so its window on the Mac resizes too; a tmux or Herdr pane keeps its size for its other clients, so the panel grows instead), and **theme** (cycles colour schemes). **keys** and × always show. The resize grip is a small tab just outside the bottom-right corner; pull it outward to grow the panel.

In the headset the title text is drawn through a WebXR layer, like the terminal, so both are equally sharp.

### Lying down

The whole room, panels and all, can turn around your head, so what was in front of you is where you look while lying back (`room/src/View.tsx`). Only the room moves: the passthrough keyboard window and the floor ring stay with your body.

- Controllers: the left stick walks you around the room, the way you are looking (1.4 m/s pushed fully). The right stick sideways turns the room 10° about you (what was on that side comes to the front); up and down raise and lower you (0.8 m/s). Tilting is on the **view** buttons. Clicking either stick brings the room to where you are looking.
- Hands: **view** on the Sessions board shows the same as buttons: **to my view**, **level**, **tilt up/down**, **turn left/right**.
- Look up for a few seconds while the room is level and a chip offers to bring the room to you; look straight ahead for a few seconds while it is tilted and one offers to level it. Pinch to accept; it never moves the room by itself.

"To my view" while looking up puts the room's seated eye height (1.2 m) at your head, turned to your gaze, so lying on a sofa you see the room as from a chair. While roughly level it only turns the room to face you and keeps the floor where it is. The tilt is remembered with the rest of the room's prefs; **level** undoes it.

Panels opened from the Sessions board open level in the room, in front of where you look, tilted or not. The passthrough keyboard window's typing detection is measured from your head (hands toward your chin, level across your eyes), so it finds the keyboard lying down too.

### Floor ring

Look down: a ring on the floor around your feet follows you around the room, turning with you so its buttons stay in front. Three discs on its front edge:

- **physical keyboard on/off**: the see-through window onto your real keyboard (remembered). It shows under your hands when they are in typing position, and not while the room's keyboard is up: turning it on puts the room's keyboard away.
- **reload**: rebuilds the room without leaving immersive mode: every panel reconnects and the models load again, but the page stays, so the session does. (A page reload ends the session, and the Quest browser's Resume did not always bring it back; code changes arrive live anyway.)
- **exit**: leaves immersive mode. The first pinch turns it red, "pinch again to exit"; a second pinch within 3 s ends the session, so a stray pinch at the floor cannot.

The ring belongs to your body, not the room: it stays on the real floor when the room tilts for lying down.

### Sessions board

A board at waist height lists what can be opened: a new local shell, every tmux session, and every Herdr pane (panes with an agent first, with its live status). It refreshes every 5 s from the bridge's `/catalog` endpoint (port 4751). Pinch a row to open it as a panel in front of you. A row that is already open says so, and pinching it focuses that panel. Grab the board's header to move it; **hide** folds it down to the header, **show** opens it again.

The × on a panel's title bar closes the panel. A tmux session or Herdr pane keeps running; a local shell ends. Reopening puts the panel back where it was, with its theme. The open set is saved in `localStorage` (`vroom.open.v1`). A first visit opens local, tmux `vroom`, and the first Herdr pane with an agent.

Endpoints: `/tmux?session=<name>` (any tmux session), `/herdr?pane=<pane id>` (without `pane`, the first pane running an agent). A Herdr panel polls `pane.read` about 7 times a second and repaints only on change; Herdr has no output stream.

### Pairing

The page server listens on every network interface so the headset can reach it (the LAN, and the tailnet), and it forwards the bridge's sockets. Without a check, anyone on the same network could open a shell on this Mac, and "the same network" includes any Wi-Fi the Mac joins. So every bridge socket requires a key, and closes with 4401 without one.

A browser gets its key by pairing once:

1. The page shows **Pair this browser**. Pinch it.
2. This Mac shows a dialog with a 4-digit code. Read it through passthrough, or lift the headset.
3. Type the 4 digits (the Quest shows a number pad). The code is single-use, good for 2 minutes and 3 tries, and a new one can be asked for every 30 seconds.
4. The bridge hands the browser a long random key, which it keeps in `localStorage` (`vroom.token`). Nothing is typed again.

A guesser on the network gets 3 chances in 10,000 per code, and every code puts a dialog on this screen.

Or skip the code: the VROOM app's window shows a **QR code** of the room's address with `#pair=<ticket>`. Scan it on the Quest (the built-in QR code scanner, or a scanner app such as OpenQR) and the room opens already paired. The ticket is random (192 bits), works once, lasts 2 minutes, and only the master key can ask the bridge for one (`{"issue": key}` on the pairing socket), so the app reads `master.key` and nothing on the network can. It sits in the URL fragment, which the browser never sends to the page server, and the page removes it from the address before anything else. The control page answers only to `Host: 127.0.0.1` or `localhost`, so a site that points its own name at 127.0.0.1 cannot read a ticket. Click another address under the main one to put that one in the QR code instead. Devices paired this way have "(QR)" in their label.

- Paired browsers are in `~/.config/vroom/devices.json`, by SHA-256 of their key, with a label and a date. Delete an entry to revoke that browser.
- `~/.config/vroom/master.key` is a long key for scripts and tests. Nobody types it. Never print it into a chat or a doc.
- To revoke everything: delete both files and `launchctl kickstart -k gui/$(id -u)/io.devhost.vroom.bridge`.

### SSH and key cards

SSH hosts are the aliases in `~/.ssh/config` and the files it includes; wildcard patterns and git remotes (GitHub, GitLab, Bitbucket) are left out. The bridge runs the system `ssh -tt -- <alias>` in a PTY, so your config, `ssh-agent`, `ProxyJump`, and `known_hosts` apply exactly as in a terminal. A host prompt or passphrase prompt appears in the panel. Only listed aliases are accepted (4404 otherwise), so a page cannot pass ssh arbitrary options. This replaces the earlier plan to use `ssh2`.

When a shell or SSH session exits, its panel says so and stays put; pinch it to start again. It does not redial by itself.

Key cards hang in the tokonoma, one per key: name, type, bits, comment, SHA256 fingerprint, whether it is loaded in `ssh-agent`, and which hosts it is offered to (from `ssh -G`). They come from `ssh-add -l` and `ssh-keygen -l` on `.pub` files; private key files are never opened. Pinch a card to bring it in front of you at reading size, and again to put it back.


Each card also says how stale the key looks. Nothing records when a key is used (the file's access time is not kept, and ssh keeps no log), so it shows what can be known: when the key was made (its `.pub` file), the last `ssh` to a host it is used for, from `~/.zsh_history` (only ssh lines are read, and only their host and time are kept; a key offered to every host counts every ssh), and a **stale?** flag for a weak key (DSA, RSA under 3072 bits) or one over two years old and unused for six months. **copy** puts the public key on the Mac's clipboard (`serve_keys`, port 4760: the `.pub` file, or `ssh-add -L` for an agent-only key; never the private key), ready for GitHub or `authorized_keys`.
### Keyboard passthrough

Meta's keyboard cutout is not available to a web page. Keyboard tracking (`XR_FB_keyboard_tracking`, and the "any keyboard" tracker that replaced it in v71/v72) is native OpenXR only, and the system "Show my keyboard" cutout only runs in Horizon Home.

Vroom builds its own. The session is `immersive-ar`, which is the only mode with passthrough. In AR, three.js clears the background to transparent and Quest shows the real world through any transparent pixel, so the room is wrapped in an opaque sphere. `KeyboardWindow` is a box that writes transparent pixels (`NoBlending`, alpha 0). It follows hand tracking: when both hands are level, a keyboard-width apart, and well below the head, the box moves under them. When the hands leave, it stays where it was, so the keyboard is easy to find again.

Needs hand tracking on (Quest Settings → Movement tracking → Hand tracking, with auto-switch from controllers). Thresholds are in `TYPING` in `App.tsx`.

Validated 2026-09-22 on the headset: the keyboard and hands show through while typing, and the room stays opaque everywhere else.

### Running it: `vroom`

Three services, each a LaunchAgent (`room/launchd/`): they start at login and come back if they stop by themselves. A fourth LaunchAgent, `io.devhost.vroom.app`, only opens the VROOM app at login.

| Service | LaunchAgent | Log |
|---|---|---|
| Page server: Vite on 4747, the room itself | `io.devhost.vroom.page` | `~/Library/Logs/vroom-page.log` |
| Bridge: terminals, dictation, iTerm2, the browser | `io.devhost.vroom.bridge` | `~/Library/Logs/vroom-bridge.log` |
| Mac windows (`vroom-windows`) | `io.devhost.vroom.windows` | `~/Library/Logs/vroom-windows.log` |

The **VROOM app** (`app/`) watches them from the menu bar: a little headset icon whose menu shows each service's state, with Start all / Restart all / Stop all, Copy for the room's address, and **Open VROOM…**, a window with the control page below. It is an [Electrobun](https://electrobun.dev) app: Bun, with the system's WebKit for its window, so it is small (21 MB). The icon is `app/assets/icon.svg` (the app) and `app/assets/tray.svg` (the menu bar, a template image), rendered into `app/icon.iconset` and `app/assets/*.png`.

The `vroom` command (`app/src/cli.ts`) does the same from a terminal:

```
vroom                                   # status, and the room's address
vroom start|stop|restart [page|bridge|windows]   # one, or all three
vroom logs [page|bridge|windows]        # follow a log
vroom ui                                # the control page, http://127.0.0.1:4740
```

`vroom ui` opens the same control page in your browser (the app's, if the app is running): the room's addresses (click to copy), each service's state, Start / Restart / Stop for each and for all, and its log. It listens on this Mac only and refuses requests from other sites. Stop unloads a LaunchAgent until you start it again, or until the next login.

Install, once:

```
cp room/launchd/*.plist ~/Library/LaunchAgents/
for p in ~/Library/LaunchAgents/io.devhost.vroom.*.plist; do launchctl bootstrap gui/$(id -u) "$p"; done
(cd app && bun link)                   # puts `vroom` on your PATH (~/.bun/bin); `bunx vroom` works too
app/install.sh                         # builds VROOM.app into ~/Applications and opens it; io.devhost.vroom.app.plist opens it at login
```

Do not also run Vite or `bridge.py` by hand: a second copy cannot take the ports, and one started first makes the LaunchAgent crash-loop (it retries every 5 s).

### tmux sizing

tmux keeps one size per window. With `window-size latest` the most recently active client sets it, and every other client is told. The bridge attaches in control mode with `-f ignore-size`, so the headset never resizes iTerm2. It asks for the settled size and pane (`display-message`), repaints with `capture-pane -e`, then streams that pane's raw `%output`. The panel resizes itself to match. Raw output only draws correctly on a terminal of the same size as the pane. Cropping to 80×24 is what garbled it.

A repaint happens on attach, and again on `%layout-change` (iTerm2 resized) or a window or pane switch.

## The room

The first space is a Japanese living room, not an abstract void. Terminals, notes, key cards, and clips are objects you place in it.

- Tatami floor, shoji screens, a low table the panels can rest against.
- A tokonoma with the key cards and pinned notes, not a settings menu.
- Windows (and the shoji) open onto a garden view. Opening them is the only way that view exists; closed, the room is the room.
- Daylight from the garden side, warm interior light from a lamp. Panels are emissive so Claude Code stays readable against either.
- Scale is real. A terminal is about the size of a monitor you would actually put in that room, at a height you can read seated or standing. Not a giant floating billboard.

Built in code (`room/src/Room.tsx`), not a downloaded model: boxes, planes, and textures drawn on canvases, so it stays light on a Quest. 15 tatami with heri and a bump map of the weave, plaster walls with hinoki posts and the kamoi beam, a board-and-batten ceiling, a paper andon for warm light. The right wall is four shoji: pinch them to slide the middle two open onto an engawa. The tokonoma on the left holds the key cards. On the back wall hangs a carved relief of Hokusai's Great Wave (`public/assets/great-wave.glb`).

Outside is "landscape forest & mountains" by dasy444 (CC-BY-4.0; see `public/assets/CREDITS.md`), compressed for Quest from Sketchfab's glTF: thousands of meshes merged into 12, textures as WebP, 26.8 MB down to 4.4 MB. The house stands at the flattest spot near the middle of the scene (found by surveying the terrain: the ground varies by 19 cm under the whole footprint), on a stone footing, turned so the open shoji frame the snowy peak at sunset. Trees and grass inside the footprint are hidden at load (they are instanced, so each is scaled to zero).

The desktop page can look around for checking: `?look=garden`, `?look=tokonoma`, `?look=back`, `?look=outside`.

A second room can come later. This one is the default, and it should be finished before a second one is started.


### Two rooms

The floor ring's **room** button switches between two rooms, remembered with the rest of the room's prefs (`?room=loft` or `?room=house` picks one for a visit):

- **house** (the default): the room built here, set in the mountain landscape (below). The landscape (and the Great Wave, shoji, andon) only load in the house.
- **loft**: "loft japanese (11)" by dasy444 (`public/assets/loft.glb`, 4.6 MB), with its own surroundings, a 360° photo of a mossy forest stream on a sphere around it. Modelled about 2.5 times life size, so it is shown at 0.4 (64 cm floor cushions, a 2.6 m ceiling). You sit on the cushion at the low table, facing its open side down the forest path, where the panels go. It has no free wall for the SSH key cards, so they stand on a rack at your right. In either room, grab the "SSH keys" bar to move the set; the place is remembered for each room.
  `loft.glb` is not in the repo: its Sketchfab Standard license does not allow redistributing it. Drop it into `room/public/assets/` to use this room. A loft built here, like the house, is on the way.

The floor ring is drawn over whatever is on the floor, so a cushion under you does not hide it.
## Hard rules

- Private key material stays on disk. A floating card shows the fingerprint and the comment. A recorded VR session must not be a key exfiltration.
- The bridge binds to localhost, and every socket requires the pairing code. The page server that proxies to it is on the LAN, so the code is the only thing between the network and a shell.
- Paste is always bracketed. Never write a multi-line clip as raw input.
- Do not attach to `iterm2-daemon-1.socket`. Reattach is iTerm2's job.
- Do not use Herdr's binary attach. It takes the pane from the TUI. The JSON socket is the share.
- Do not put the app being previewed in an iframe in the headset. The headset gets frames. The page loads on the Mac.
- Do not point the preview MCP at your daily Chrome, and do not forward its debugging port into a VM.

## Layout

Not built yet. Intended shape:

```
bridge/     Node process. SSH, PTY, iTerm2 API, tmux control, Herdr socket, clip store.
            WebSocket only, localhost only.
room/       React Three Fiber + XR. The living room, panels, key cards, clips.
assets/     The room. glTF, textures. No session state.
```

## Name

Spoken: "a room for your machines."

The acronym on the splash screen, if the expansion is too long: **V**irtually **R**each **O**ut, **O**perate **M**achines.
