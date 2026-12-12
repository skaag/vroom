# VROOM

**Virtual Room of Operators, Objects & Machines** — a VR room for the machines you already SSH into.

Put the headset on and the same shells, notes, and paste clips are in front of you. Take it off and they are still there.

One local bridge runs on your Mac. A WebXR room opens in your browser (desktop Chrome, or a Quest browser on the same network). The headset never sees your private keys and never owns a terminal: it gets a WebSocket, and the bridge does the rest.

| In the room | What it actually is |
|---|---|
| Terminal panel | An xterm canvas, textured onto a plane, fed by a PTY stream |
| Key card | Fingerprint, comment, algorithm, and which host it unlocks — never the key bytes |
| Note / document | A floating text panel |
| Clipboard clip | A labeled blob, pasted as bracketed paste so a multi-line clip does not run line by line |
| App preview | A Chrome on the Mac, streamed onto a plane — not an iframe |

## Requirements

- **macOS** for the bridge (PTY, launchd, iTerm2/tmux/Herdr integration, Chrome, window capture).
- **Node 20+** for the room.
- **Python 3.9+** with [`websockets`](https://pypi.org/project/websockets/) for the bridge.
- A **WebXR headset** (Quest) or desktop Chrome to look at the room.
- Optional, picked up if present: tmux, [Herdr](https://herdr.dev), iTerm2 (Python API enabled), Google Chrome, [`uv`](https://docs.astral.sh/uv/) (dictation).

## Quick start

```sh
# the room
cd room
npm install

# the bridge (a second terminal; it owns the PTYs and the pairing key)
python3 -m pip install -r room/pty/requirements.txt
python3 room/pty/bridge.py

# the room server
cd room && npm run dev
```

Then open `https://<your-mac>.local:31337/` (the certificate is issued for whatever addresses the Mac has when the server starts), pinch **Pair this browser**, and type the 4-digit code shown on the Mac.

On the headset the same URL opens in Quest Browser. Nothing needs to be installed on it.

## What is in the room

- **Panels** for local shells, SSH hosts, tmux sessions, Herdr panes, iTerm2 sessions, a Chrome preview, and Mac windows. Grab the title bar to move, the corner grip to resize, pinches to click.
- **A terminal keyboard** drawn in the room, for when you have no physical one: full US layout, modifiers, arrows, and a top strip with Esc, Ctrl keys, and paging.
- **A Sessions board** listing everything that could be opened, refreshed from the bridge.
- **Key cards** for your SSH keys in the tokonoma, and **dictation** (Whisper, on the Mac) into any panel.
- **Two rooms** to work in: the loft, an open studio with a glass wall onto the forest, and the house, a Japanese living room in the mountain landscape. The floor ring's **room** button switches; grab the ring's discs to toggle the keyboard window, reload the room, or exit.

## Layout

```
room/       The WebXR room: React Three Fiber, panels, keyboard (src/)
            and the local bridge (pty/): Python, PTY, SSH, tmux, Herdr,
            iTerm2, Chrome, Mac windows, dictation, pairing.
app/        The VROOM menu-bar app (Electrobun) and the `vroom` CLI.
docs/       Design notes (DESIGN.md): the reasoning behind the bridge,
            the session backends, the layers, and the rooms.
```

## Development

The room and the bridge need nothing beyond the requirements above:

```sh
cd room && npm test                             # vitest
/usr/bin/python3 -m unittest discover -s room/pty/tests   # the bridge's pure helpers
```

The menu-bar app (`app/`) is built with the [hutch](https://electrobun.dev) toolchain: `cd app && hutch install` fetches the (not committed) devkit, then `app/install.sh` builds VROOM.app.

## Credits

The room's 3D assets, fonts, and their licenses are listed in [`room/public/assets/CREDITS.md`](room/public/assets/CREDITS.md).

## License

[MIT](LICENSE).
