// vroom-windows: Mac windows for the room. Built by build.sh next to it.
//
// Runs as its own LaunchAgent (io.devhost.vroom.windows, see install.sh), so
// macOS asks for Screen Recording and Accessibility for this program by name.
// Started by the bridge instead, the permission would be asked of the
// bridge's Python, and granting that would grant every Python script.
//
//   vroom-windows serve <socket path>
//     Listens on a Unix socket (owner only). Each connection sends one line:
//       "list"          one message: the windows on screen, then closes
//       "stream <id>"   that window's frames until the connection closes;
//                       JSON lines sent on the same connection are input
//   vroom-windows list | stream <id>
//     The same on stdout / stdin, for trying it by hand.
//
// Messages out: a 4-byte big-endian length, then "J" + JPEG bytes, or
// "M" + JSON ({"viewport": [w, h], "title": ...}, {"windows": [...]},
// {"error": ...}).
// Input lines, the browser panel's protocol (x and y in the window's points
// from its top left):
//   {"type": "mouse", "event": "mousePressed" | "mouseReleased" | "mouseMoved", "x", "y"}
//   {"type": "wheel", "x", "y", "dy"}
//   {"type": "input", "text": terminal-style bytes}
// A click brings the window forward and goes through the screen when the
// window is then on top there; otherwise it, like scrolls and keys, is sent
// to the window's app directly.

import AppKit
import IOKit.pwr_mgt
import CoreImage
import Foundation
import ScreenCaptureKit

let MAX_WIDTH = 2560.0 // pixels; a big window is scaled down to this
let SCALE = 1.5 // pixels per point: sharper than 1x, lighter than Retina's 2x

// Where messages go: a socket connection, or stdout.
final class Sink {
    let fd: Int32
    let lock = NSLock()
    private(set) var open = true
    init(fd: Int32) { self.fd = fd }

    @discardableResult
    func send(_ tag: UInt8, _ body: Data) -> Bool {
        var length = UInt32(body.count + 1).bigEndian
        var out = Data(bytes: &length, count: 4)
        out.append(tag)
        out.append(body)
        lock.lock()
        defer { lock.unlock() }
        guard open else { return false }
        let ok = out.withUnsafeBytes { raw -> Bool in
            var sent = 0
            while sent < raw.count {
                let n = write(fd, raw.baseAddress! + sent, raw.count - sent)
                if n <= 0 { return false }
                sent += n
            }
            return true
        }
        if !ok { open = false }
        return ok
    }

    func json(_ object: Any) {
        if let data = try? JSONSerialization.data(withJSONObject: object) { send(UInt8(ascii: "M"), data) }
    }
}

// Lines in, from a socket or stdin.
final class Lines {
    let fd: Int32
    var buffer = Data()
    init(fd: Int32) { self.fd = fd }

    func next() -> String? {
        while true {
            if let newline = buffer.firstIndex(of: 10) {
                let line = String(decoding: buffer[buffer.startIndex..<newline], as: UTF8.self)
                buffer.removeSubrange(buffer.startIndex...newline)
                return line
            }
            var chunk = [UInt8](repeating: 0, count: 4096)
            let n = read(fd, &chunk, chunk.count)
            if n <= 0 { return nil }
            buffer.append(contentsOf: chunk[0..<n])
        }
    }
}

// Waits for async work from a plain thread.
func blocking<T>(_ work: @escaping () async throws -> T) throws -> T {
    let done = DispatchSemaphore(value: 0)
    var result: Result<T, Error>!
    Task {
        do { result = .success(try await work()) } catch { result = .failure(error) }
        done.signal()
    }
    done.wait()
    return try result.get()
}

// Windows worth showing: on the normal layer, with a size.
func onScreen() throws -> [SCWindow] {
    let content = try blocking { try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true) }
    return content.windows.filter {
        $0.windowLayer == 0 && $0.frame.width > 80 && $0.frame.height > 60 && $0.owningApplication != nil
            && $0.owningApplication?.bundleIdentifier != "com.apple.dock"
    }
}

// Whether the Mac's screen is locked. From the I/O Registry's
// IOConsoleLocked, which reads the same from any process; the session
// dictionary said "locked" to this background service when it was not.
func screenLocked() -> Bool {
    let root = IORegistryGetRootEntry(kIOMainPortDefault)
    defer { IOObjectRelease(root) }
    guard let value = IORegistryEntryCreateCFProperty(root, "IOConsoleLocked" as CFString, kCFAllocatorDefault, 0)?.takeRetainedValue() else {
        return false
    }
    return (value as? Bool) == true
}

func describe(_ w: SCWindow) -> [String: Any] {
    [
        "id": Int(w.windowID),
        "app": w.owningApplication?.applicationName ?? "",
        "title": w.title ?? "",
        "pid": Int(w.owningApplication?.processID ?? 0),
        "x": w.frame.origin.x, "y": w.frame.origin.y, "w": w.frame.width, "h": w.frame.height,
    ]
}

final class Capture: NSObject, SCStreamOutput, SCStreamDelegate {
    let window: SCWindow
    let sink: Sink
    let context = CIContext()
    var stream: SCStream?
    var last: Data?
    let stopped = DispatchSemaphore(value: 0)
    // What macOS reported for each frame, told to the log every 10 s, so a
    // black panel says why (a window on another Space comes back blank).
    var counts: [String: Int] = [:]
    var told = Date()

    init(window: SCWindow, sink: Sink) {
        self.window = window
        self.sink = sink
    }

    func start() throws {
        let filter = SCContentFilter(desktopIndependentWindow: window)
        let config = SCStreamConfiguration()
        let scale = min(SCALE, MAX_WIDTH / window.frame.width)
        config.width = Int(window.frame.width * scale)
        config.height = Int(window.frame.height * scale)
        config.minimumFrameInterval = CMTime(value: 1, timescale: 20)
        config.showsCursor = false
        config.pixelFormat = kCVPixelFormatType_32BGRA
        let title = screenLocked() ? "the Mac is locked: unlock it to see its windows" : (window.title ?? "")
        sink.json(["viewport": [window.frame.width, window.frame.height], "title": title])
        let stream = SCStream(filter: filter, configuration: config, delegate: self)
        try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: DispatchQueue(label: "frames"))
        try blocking { try await stream.startCapture() }
        self.stream = stream
    }

    func stop() {
        if let stream { try? blocking { try await stream.stopCapture() } }
        stream = nil
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen else { return }
        var status = SCFrameStatus.complete
        if let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
            let raw = attachments.first?[.status] as? Int, let reported = SCFrameStatus(rawValue: raw)
        {
            status = reported
        }
        tally(status, hasImage: sample.imageBuffer != nil)
        // Only frames with something new in them; idle ones repeat the last.
        // Except before the first: a window that is not changing (a chat
        // app, sitting there) may never send a "complete" frame, only idle
        // ones, and the panel would stay black.
        guard status == .complete || (last == nil && status == .idle), let pixels = sample.imageBuffer else { return }
        let image = CIImage(cvPixelBuffer: pixels)
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
            let jpeg = context.jpegRepresentation(of: image, colorSpace: space, options: [kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: 0.8])
        else { return }
        // macOS calls most frames of a still window new; the same picture
        // twice is not sent twice.
        if jpeg == last { return }
        last = jpeg
        sink.send(UInt8(ascii: "J"), jpeg)
    }

    func tally(_ status: SCFrameStatus, hasImage: Bool) {
        let name: String
        switch status {
        case .complete: name = hasImage ? "complete" : "complete-empty"
        case .idle: name = "idle"
        case .blank: name = "blank"
        case .suspended: name = "suspended"
        case .started: name = "started"
        case .stopped: name = "stopped"
        @unknown default: name = "other"
        }
        counts[name, default: 0] += 1
        if Date().timeIntervalSince(told) > 10 {
            let summary = counts.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value)" }.joined(separator: " ")
            FileHandle.standardError.write("window \(window.windowID): \(summary)\n".data(using: .utf8)!)
            counts = [:]
            told = Date()
        }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        sink.json(["error": "capture stopped: \(error.localizedDescription)"])
    }
}

// Input. The window's frame is fetched again for each event: it may have moved.
final class Input {
    let windowID: CGWindowID
    let pid: pid_t
    var pressed = false

    init(windowID: CGWindowID, pid: pid_t) {
        self.windowID = windowID
        self.pid = pid
    }

    func frame() -> CGRect? {
        guard let info = CGWindowListCopyWindowInfo([.optionIncludingWindow], windowID) as? [[String: Any]],
            let bounds = info.first?[kCGWindowBounds as String] as? [String: CGFloat]
        else { return nil }
        return CGRect(x: bounds["X"] ?? 0, y: bounds["Y"] ?? 0, width: bounds["Width"] ?? 0, height: bounds["Height"] ?? 0)
    }

    // Ask for the window to come forward (when its panel opens and it has
    // not drawn: some apps stop drawing covered windows). Through
    // Accessibility: a background program's plain activate() is ignored.
    // macOS may still keep the app you last used in front; clicks and keys
    // do not depend on this, they are sent to the app directly.
    func raise() {
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetAttributeValue(app, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &value) == .success,
            let windows = value as? [AXUIElement], let target = frame()
        else { return }
        for element in windows {
            var position: CFTypeRef?
            var size: CFTypeRef?
            AXUIElementCopyAttributeValue(element, kAXPositionAttribute as CFString, &position)
            AXUIElementCopyAttributeValue(element, kAXSizeAttribute as CFString, &size)
            var point = CGPoint.zero
            var extent = CGSize.zero
            if let position { AXValueGetValue(position as! AXValue, .cgPoint, &point) }
            if let size { AXValueGetValue(size as! AXValue, .cgSize, &extent) }
            if abs(point.x - target.minX) < 2 && abs(point.y - target.minY) < 2 && abs(extent.width - target.width) < 2 {
                AXUIElementPerformAction(element, kAXRaiseAction as CFString)
                return
            }
        }
    }

    // Whether this window is the one on top at a point of the screen: then a
    // click through the screen lands on it.
    func onTop(at point: CGPoint) -> Bool {
        guard let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
            return false
        }
        for info in windows where (info[kCGWindowLayer as String] as? Int) == 0 {
            guard let bounds = info[kCGWindowBounds as String] as? [String: CGFloat] else { continue }
            let rect = CGRect(x: bounds["X"] ?? 0, y: bounds["Y"] ?? 0, width: bounds["Width"] ?? 0, height: bounds["Height"] ?? 0)
            if rect.contains(point) { return (info[kCGWindowNumber as String] as? Int).map { CGWindowID($0) == windowID } ?? false }
        }
        return false
    }

    // How this press, and the drag and release after it, are delivered.
    var throughScreen = false

    func mouse(_ event: String, _ x: Double, _ y: Double) {
        guard let frame = frame() else { return }
        let at = CGPoint(x: frame.minX + x, y: frame.minY + y)
        let type: CGEventType
        switch event {
        case "mousePressed":
            // Bring the window forward, then click through the screen if it
            // is on top there: a real click, which every app takes, and which
            // makes the app active. Apps ignore a click sent straight to them
            // while they are not active (Telegram), or take it only as
            // "activate". If it stays covered, send it straight anyway.
            raise()
            usleep(120_000)
            throughScreen = onTop(at: at)
            FileHandle.standardError.write("window \(windowID): press \(throughScreen ? "through the screen" : "sent to the app (still covered)")\n".data(using: .utf8)!)
            type = .leftMouseDown
            pressed = true
        case "mouseReleased":
            type = .leftMouseUp
            pressed = false
        default:
            guard pressed else { return } // hovering in the room sends nothing
            type = .leftMouseDragged
        }
        guard let click = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: at, mouseButton: .left) else { return }
        click.setIntegerValueField(.mouseEventClickState, value: 1)
        if throughScreen {
            click.post(tap: .cghidEventTap)
        } else {
            click.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: Int64(windowID))
            click.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: Int64(windowID))
            click.postToPid(pid)
        }
    }

    func wheel(_ x: Double, _ y: Double, _ dy: Double) {
        guard let frame = frame(),
            let scroll = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: Int32(-dy), wheel2: 0, wheel3: 0)
        else { return }
        // To the app, at the point in its window, like the clicks.
        scroll.location = CGPoint(x: frame.minX + x, y: frame.minY + y)
        scroll.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: Int64(windowID))
        scroll.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: Int64(windowID))
        scroll.postToPid(pid)
    }

    // Terminal-style bytes from the room, as key presses to this app.
    static let keys: [(String, CGKeyCode)] = [
        ("\u{1b}[3~", 117), ("\u{1b}[5~", 116), ("\u{1b}[6~", 121),
        ("\u{1b}[A", 126), ("\u{1b}[B", 125), ("\u{1b}[C", 124), ("\u{1b}[D", 123), ("\u{1b}[H", 115), ("\u{1b}[F", 119),
        ("\r", 36), ("\u{7f}", 51), ("\u{08}", 51), ("\t", 48), ("\u{1b}", 53),
    ]

    static let letterKeys: [Character: CGKeyCode] = [
        "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13,
        "e": 14, "r": 15, "y": 16, "t": 17, "o": 31, "u": 32, "i": 34, "p": 35, "l": 37, "j": 38, "k": 40, "n": 45, "m": 46,
    ]

    func type(_ text: String) {
        var rest = Substring(text)
        while !rest.isEmpty {
            if let (sequence, code) = Input.keys.first(where: { rest.hasPrefix($0.0) }) {
                press(code)
                rest = rest.dropFirst(sequence.count)
                continue
            }
            let ch = rest.removeFirst()
            if let ascii = ch.asciiValue, ascii < 0x20 {
                // Ctrl+letter: the letter's key with Control held.
                if let code = Input.letterKeys[Character(UnicodeScalar(ascii + 96))] { press(code, flags: .maskControl) }
                continue
            }
            let units = Array(String(ch).utf16)
            for down in [true, false] {
                let event = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: down)
                event?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
                event?.postToPid(pid)
            }
        }
    }

    func press(_ code: CGKeyCode, flags: CGEventFlags = []) {
        for down in [true, false] {
            let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down)
            event?.flags = flags
            event?.postToPid(pid)
        }
    }

    func handle(_ line: String) {
        guard let data = line.data(using: .utf8),
            let message = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return }
        let x = message["x"] as? Double ?? 0
        let y = message["y"] as? Double ?? 0
        // Pointer input is logged (kind and place; never keys), so a click that
        // does nothing can be traced.
        if let type = message["type"] as? String, type != "input" {
            let event = message["event"] as? String ?? ""
            if event != "mouseMoved" {
                FileHandle.standardError.write("window \(windowID): \(type) \(event) at \(Int(x)),\(Int(y))\n".data(using: .utf8)!)
            }
        }
        DispatchQueue.main.async {
            switch message["type"] as? String {
            case "mouse": self.mouse(message["event"] as? String ?? "mouseMoved", x, y)
            case "wheel": self.wheel(x, y, message["dy"] as? Double ?? 0)
            case "input": self.type(message["text"] as? String ?? "")
            default: break
            }
        }
    }
}

// One request: "list", or "stream <id>" followed by input lines until the
// other side closes. Runs on its own thread.
func serve(command: String, sink: Sink, lines: Lines) {
    do {
        let words = command.split(separator: " ")
        switch words.first {
        case "list":
            sink.json(["windows": try onScreen().map(describe)])
        case "stream":
            guard words.count > 1, let id = UInt32(words[1]),
                let window = try onScreen().first(where: { $0.windowID == id })
            else {
                sink.json(["error": "no such window"])
                return
            }
            // A sleeping display draws nothing, and a locked Mac shares no
            // windows: keep the display awake while a window is in the room
            // (what `caffeinate -d` does), and say so if it is locked.
            var awake: IOPMAssertionID = 0
            IOPMAssertionCreateWithName(
                kIOPMAssertPreventUserIdleDisplaySleep as CFString,
                IOPMAssertionLevel(kIOPMAssertionLevelOn),
                "VROOM is showing a Mac window in the headset" as CFString,
                &awake
            )
            defer { IOPMAssertionRelease(awake) }
            let capture = Capture(window: window, sink: sink)
            try capture.start()
            let input = Input(windowID: id, pid: window.owningApplication?.processID ?? 0)
            // Some apps (Telegram, among others) stop drawing a window that
            // is covered, and then macOS has no picture of it to give: only
            // "idle" frames with nothing in them. If nothing has come after a
            // second, bring the window forward once so it draws.
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) {
                if capture.last == nil {
                    FileHandle.standardError.write("window \(id): no picture yet, bringing it forward\n".data(using: .utf8)!)
                    input.raise()
                }
            }
            while let line = lines.next() { input.handle(line) }
            capture.stop()
        default:
            sink.json(["error": "unknown request"])
        }
    } catch {
        sink.json(["error": error.localizedDescription])
    }
}

func listen(at path: String) -> Never {
    unlink(path)
    let server = socket(AF_UNIX, SOCK_STREAM, 0)
    var address = sockaddr_un()
    address.sun_family = sa_family_t(AF_UNIX)
    withUnsafeMutableBytes(of: &address.sun_path) { raw in
        let bytes = Array(path.utf8.prefix(raw.count - 1))
        raw.copyBytes(from: bytes + [0])
    }
    let bound = withUnsafePointer(to: &address) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(server, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
    }
    guard bound == 0, listen(server, 8) == 0 else {
        FileHandle.standardError.write("cannot listen on \(path)\n".data(using: .utf8)!)
        exit(1)
    }
    chmod(path, 0o600) // this user only
    FileHandle.standardError.write("vroom-windows listening on \(path)\n".data(using: .utf8)!)
    while true {
        let client = accept(server, nil, nil)
        if client < 0 { continue }
        Thread {
            let lines = Lines(fd: client)
            if let command = lines.next() { serve(command: command, sink: Sink(fd: client), lines: lines) }
            close(client)
        }.start()
    }
}

signal(SIGPIPE, SIG_IGN) // a closed connection is a failed write, not a crash
let arguments = CommandLine.arguments
Thread {
    switch arguments.dropFirst().first {
    case "serve":
        guard arguments.count > 2 else { exit(64) }
        listen(at: arguments[2])
    case "list", "stream":
        serve(command: arguments.dropFirst().joined(separator: " "), sink: Sink(fd: 1), lines: Lines(fd: 0))
        exit(0)
    default:
        FileHandle.standardError.write("usage: vroom-windows serve <socket> | list | stream <window id>\n".data(using: .utf8)!)
        exit(64)
    }
}.start()
RunLoop.main.run()
