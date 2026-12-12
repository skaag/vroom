"""Speech to text for dictation, run by the bridge (bridge.py, serve_dictate).

A separate process because it needs MLX and numpy, which the bridge's system
Python does not have; the bridge starts it with `uv run --with mlx-whisper`.
It stays running so the model is loaded once.

Requests on stdin: 4-byte little-endian length, then that many bytes of
16 kHz mono float32 audio. One JSON line per request on stdout:
{"text": "..."}. Nothing it hears is logged.
"""

import json
import os
import struct
import sys

import mlx_whisper
import numpy as np

MODEL = "mlx-community/whisper-large-v3-turbo"

# Words Whisper should expect, so names come out spelled right ("Claude
# Code", not "cloud code"). Given to it as the text that came before. Add
# your own in ~/.config/vroom/dictation-words.txt, one per line; the file is
# read for every phrase, so a change applies at once.
WORDS = [
    "Claude", "Claude Code", "VROOM", "tmux", "Herdr", "iTerm2", "SSH", "WebXR",
    "Quest", "Whisper", "GitHub", "GitLab", "npm", "pnpm", "Vite", "TypeScript",
    "hollo.ai", "MoneyMatched", "Plantmate", "EatToLive", "NiceJewish",
]
WORDS_FILE = os.path.expanduser("~/.config/vroom/dictation-words.txt")


def vocabulary():
    words = list(WORDS)
    try:
        with open(WORDS_FILE) as f:
            words += [line.strip() for line in f if line.strip() and not line.startswith("#")]
    except FileNotFoundError:
        pass
    return "Glossary: " + ", ".join(words) + "."


# What Whisper says when it hears breath, a keyboard, or nothing at all.
# The page only sends audio it thinks is speech, but some still slips by.
PHANTOMS = {
    "",
    "you",
    "thank you",
    "thank you.",
    "thanks for watching!",
    "thanks for watching.",
    "bye.",
    ".",
}


def read_exact(n):
    data = b""
    while len(data) < n:
        chunk = sys.stdin.buffer.read(n - len(data))
        if not chunk:
            sys.exit(0)
        data += chunk
    return data


def main():
    # Load the model before the first request, so the first phrase is quick.
    mlx_whisper.transcribe(np.zeros(1600, dtype=np.float32), path_or_hf_repo=MODEL)
    print(json.dumps({"ready": True}), flush=True)
    while True:
        (length,) = struct.unpack("<I", read_exact(4))
        audio = np.frombuffer(read_exact(length), dtype=np.float32)
        result = mlx_whisper.transcribe(
            audio,
            path_or_hf_repo=MODEL,
            # Each phrase stands alone: carrying text over is what makes
            # Whisper repeat itself on the next phrase.
            condition_on_previous_text=False,
            initial_prompt=vocabulary(),
        )
        text = str(result.get("text", "")).strip()
        # With nothing to hear, Whisper can read the glossary back.
        if text.lower() in PHANTOMS or text.startswith("Glossary"):
            text = ""
        print(json.dumps({"text": text}), flush=True)


if __name__ == "__main__":
    main()
