"""Unit tests of the bridge's pure helpers: no sockets, no PTYs, no Mac.

Run from the repo root:  /usr/bin/python3 -m unittest discover -s room/pty/tests -v
"""

import json
import os
import struct
import sys
import tempfile
import unittest

# Importing the bridge reads (and may create) its config dir; point it at a
# throwaway one so a test run never touches the real ~/.config/vroom.
os.environ["VROOM_DIR"] = tempfile.mkdtemp(prefix="vroom-test-")
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import bridge  # noqa: E402


class Unescape(unittest.TestCase):
    def test_octal_escapes_become_bytes(self):
        self.assertEqual(bridge.unescape(b"a\\015\\012b"), b"a\r\nb")

    def test_other_backslashes_stay(self):
        self.assertEqual(bridge.unescape(b"\\x\\0"), b"\\x\\0")

    def test_truncated_escape_stays(self):
        self.assertEqual(bridge.unescape(b"ab\\01"), b"ab\\01")


class HerdrInputs(unittest.TestCase):
    def test_text_merges(self):
        self.assertEqual(bridge.herdr_inputs("hi!"), [("text", "hi!")])

    def test_named_keys(self):
        self.assertEqual(bridge.herdr_inputs("\x7f"), [("keys", ["backspace"])])
        self.assertEqual(bridge.herdr_inputs("\x1b[A"), [("keys", ["up"])])

    def test_ctrl_and_alt(self):
        self.assertEqual(bridge.herdr_inputs("\x01"), [("keys", ["ctrl+a"])])
        self.assertEqual(bridge.herdr_inputs("\x1b\r"), [("keys", ["alt+enter"])])

    def test_mixed_runs(self):
        self.assertEqual(
            bridge.herdr_inputs("a\tb"),
            [("text", "a"), ("keys", ["tab"]), ("text", "b")],
        )

    def test_unknown_escape_passes_as_text(self):
        self.assertEqual(bridge.herdr_inputs("\x1b[3~"), [("text", "\x1b[3~")])


class BrowserInputs(unittest.TestCase):
    def test_text(self):
        self.assertEqual(bridge.browser_inputs("hey"), [("text", "hey")])

    def test_enter_is_a_key(self):
        self.assertEqual(bridge.browser_inputs("\r"), [("key", ("Enter", 13))])

    def test_control_chars_dropped(self):
        self.assertEqual(bridge.browser_inputs("\x00\x01a"), [("text", "a")])

    def test_arrow(self):
        self.assertEqual(bridge.browser_inputs("\x1b[D"), [("key", ("ArrowLeft", 37))])


class Clean(unittest.TestCase):
    def test_spoken_punctuation(self):
        self.assertEqual(bridge.clean("hello period"), "hello.")
        self.assertEqual(bridge.clean("why question mark"), "why?")

    def test_new_line(self):
        self.assertEqual(bridge.clean("one new line two"), "one\ntwo")

    def test_control_characters_go(self):
        self.assertEqual(bridge.clean("a\x00b\tc"), "abc")


class SshConfigHosts(unittest.TestCase):
    def test_aliases_from_config_and_includes(self):
        home = tempfile.mkdtemp(prefix="vroom-home-")
        ssh = os.path.join(home, ".ssh")
        os.makedirs(ssh)
        with open(os.path.join(ssh, "config"), "w") as f:
            f.write("Host alpha beta\n  HostName a.example\nInclude extra.conf\nHost *.wild !neg\nHost github.com\n")
        with open(os.path.join(ssh, "extra.conf"), "w") as f:
            f.write("Host gamma\n")
        old = os.environ.get("HOME")
        os.environ["HOME"] = home
        try:
            self.assertEqual(bridge.ssh_config_hosts(), ["alpha", "beta", "gamma"])
        finally:
            if old is not None:
                os.environ["HOME"] = old


class PickPane(unittest.TestCase):
    PANES = [{"pane_id": "1"}, {"pane_id": "2", "agent": "claude"}, {"pane_id": "3", "focused": True}]

    def test_agent_wins(self):
        self.assertEqual(bridge.pick_pane(self.PANES), "2")

    def test_focused_next(self):
        self.assertEqual(bridge.pick_pane(self.PANES[:1] + self.PANES[2:]), "3")

    def test_any_else(self):
        self.assertEqual(bridge.pick_pane(self.PANES[:1]), "1")

    def test_none(self):
        self.assertIsNone(bridge.pick_pane([]))


class Subprotocol(unittest.TestCase):
    def test_echoes_only_a_known_key(self):
        devices = {bridge.digest("good"): {"label": "test", "paired": "2026-12-12"}}
        with open(bridge.DEVICES_FILE, "w") as f:
            json.dump(devices, f)
        self.assertEqual(bridge.select_subprotocol(None, ["nope", "good"]), "good")
        self.assertIsNone(bridge.select_subprotocol(None, ["nope"]))
        self.assertEqual(bridge.select_subprotocol(None, [bridge.MASTER]), bridge.MASTER)

    def test_no_offers(self):
        self.assertIsNone(bridge.select_subprotocol(None, []))


class Frames(unittest.TestCase):
    def test_one_frame(self):
        frames = bridge.Frames()
        self.assertEqual(frames.feed(struct.pack(">I", 3) + b"abc"), [b"abc"])

    def test_split_across_chunks(self):
        frames = bridge.Frames()
        whole = struct.pack(">I", 5) + b"hello"
        self.assertEqual(frames.feed(whole[:3]), [])
        self.assertEqual(frames.feed(whole[3:7]), [])
        self.assertEqual(frames.feed(whole[7:]), [b"hello"])

    def test_several_frames_in_one_chunk(self):
        frames = bridge.Frames()
        self.assertEqual(
            frames.feed(struct.pack(">I", 1) + b"a" + struct.pack(">I", 2) + b"bc"),
            [b"a", b"bc"],
        )

    def test_empty_frame(self):
        frames = bridge.Frames()
        self.assertEqual(frames.feed(struct.pack(">I", 0)), [b""])

    def test_refuses_a_huge_announced_frame(self):
        frames = bridge.Frames(max_size=8)
        with self.assertRaises(ValueError):
            frames.feed(struct.pack(">I", 9))


if __name__ == "__main__":
    unittest.main()
