import { pairingCode, withCode } from './auth'

// Room settings live in the browser (fast, works offline) and on the bridge
// (bridge.py, serve_prefs), because a browser's storage belongs to one
// address: when the Mac changes networks, the headset opens the room at a
// new address with nothing in it. The bridge's copy brings the room back.
const KEYS = ['vroom.panels.v1', 'vroom.open.v1']

let socket: WebSocket | undefined
let timer: ReturnType<typeof setTimeout> | undefined

function snapshot(): Record<string, string> {
  const prefs: Record<string, string> = {}
  try {
    for (const key of KEYS) {
      const value = localStorage.getItem(key)
      if (value !== null) prefs[key] = value
    }
  } catch {
    // No storage: nothing to send.
  }
  return prefs
}

function connect(): WebSocket {
  if (socket && socket.readyState <= WebSocket.OPEN) return socket
  socket = new WebSocket(withCode(`wss://${location.host}/prefs`))
  return socket
}

/**
 * Before the room is drawn: take the bridge's copy if it has one, or give
 * it ours if it has none. Gives up after 2 s and uses the browser's copy.
 */
export function pullPrefs(): Promise<void> {
  if (!pairingCode()) return Promise.resolve()
  return new Promise((resolve) => {
    const done = setTimeout(resolve, 2000)
    const ws = connect()
    ws.addEventListener(
      'message',
      (event) => {
        clearTimeout(done)
        try {
          const stored = (JSON.parse(String(event.data)) as { prefs: Record<string, string> }).prefs
          if (Object.keys(stored).length === 0) {
            pushPrefs() // first visit since this existed: the bridge learns ours
          } else {
            for (const [key, value] of Object.entries(stored)) {
              if (KEYS.includes(key)) localStorage.setItem(key, value)
            }
          }
        } catch {
          // Keep what the browser has.
        }
        resolve()
      },
      { once: true },
    )
    ws.addEventListener('error', () => resolve(), { once: true })
  })
}

/** After any change: tell the bridge, at most once every 400 ms. */
export function pushPrefs() {
  clearTimeout(timer)
  timer = setTimeout(() => {
    const ws = connect()
    const send = () => ws.send(JSON.stringify({ prefs: snapshot() }))
    if (ws.readyState === WebSocket.OPEN) send()
    else ws.addEventListener('open', send, { once: true })
  }, 400)
}
