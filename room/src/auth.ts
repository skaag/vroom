// The bridge refuses every socket that does not carry a key (bridge.py,
// `authorized`). A browser gets one by pairing once with a 4-digit code
// shown on the Mac, and keeps it here.
import { send } from './bus'

const KEY = 'vroom.token'

export function savedToken(): string {
  try {
    return localStorage.getItem(KEY) ?? ''
  } catch {
    return ''
  }
}

function keep(token: string) {
  try {
    localStorage.setItem(KEY, token)
  } catch {
    // Not kept; the next visit asks to pair again.
  }
}

/**
 * Pair this browser: the Mac shows a 4-digit code, you type it here, and
 * the bridge hands back a long key this browser keeps (bridge.py,
 * serve_pair). `ask` is called with a prompt and returns the digits typed.
 */
export function pairWithCode(
  ask: (prompt: string) => Promise<string>,
  say: (message: string) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`wss://${location.host}/pair`)
    const label = browserLabel()
    const prompt = async (message: string) => {
      const pin = await ask(message)
      socket.send(JSON.stringify({ pin }))
    }
    socket.addEventListener('open', () => socket.send(JSON.stringify({ start: true, label })))
    socket.addEventListener('message', (event) => {
      const reply = JSON.parse(String(event.data)) as { waiting?: number; token?: string; error?: string; left?: number }
      if (reply.token) {
        keep(reply.token)
        socket.close()
        resolve()
      } else if (reply.waiting !== undefined) {
        void prompt('Type the 4-digit code shown on your Mac.')
      } else if (reply.error === 'wrong code') {
        void prompt(`Not that one. ${reply.left} ${reply.left === 1 ? 'try' : 'tries'} left.`)
      } else {
        say(`Pairing: ${reply.error}. Press Pair to get a new code.`)
        socket.close()
        reject(new Error(reply.error))
      }
    })
    socket.addEventListener('error', () => reject(new Error('bridge unreachable')))
  })
}

/**
 * Pair with the ticket in a QR code from the VROOM app: the room's address
 * with #pair=<ticket>. The fragment never reaches the page server or its log.
 * Resolves true if this browser now has a key.
 */
export function pairWithTicket(ticket: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new WebSocket(`wss://${location.host}/pair`)
    socket.addEventListener('open', () => socket.send(JSON.stringify({ ticket, label: browserLabel() })))
    socket.addEventListener('message', (event) => {
      const reply = JSON.parse(String(event.data)) as { token?: string }
      if (reply.token) keep(reply.token)
      socket.close()
      resolve(Boolean(reply.token))
    })
    socket.addEventListener('error', () => resolve(false))
  })
}

function browserLabel() {
  return /OculusBrowser|Quest/i.test(navigator.userAgent) ? 'Quest Browser' : 'desktop browser'
}

/** Open a bridge socket. The saved key goes as a WebSocket subprotocol (a
 * header), so it never lands in a URL, a log, or browser history. */
export function openSocket(url: string): WebSocket {
  const token = savedToken()
  return token ? new WebSocket(url, [token]) : new WebSocket(url)
}

/** Close code the bridge uses when the pairing code is wrong or missing. */
export const NOT_PAIRED = 4401

export function announceUnpaired() {
  send('unpaired', undefined)
}
