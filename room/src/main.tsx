import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createXRStore } from '@react-three/xr'
import { XRDevice, metaQuest3 } from 'iwer'
import { DevUI } from '@iwer/devui'
import { App } from './App'
import { pairWithCode, pairWithTicket, pairingCode, withCode } from './auth'
import { resetLayouts } from './layout'
import { pullPrefs } from './sync'
import { takeGrantedSessions } from './granted'
import './index.css'

const overlay = document.getElementById('overlay') ?? undefined
// offerSession defaults to true, and then prefers immersive-ar when the
// browser supports it. Quest does, so the room opened in passthrough.
// Plane and mesh detection do the same thing from inside a VR session:
// Quest enables the cameras to answer them. Neither is needed to read a shell.
export const store = createXRStore({
  domOverlay: overlay,
  emulate: false,
  offerSession: false,
  // Taking the session back when the Quest offers it (Resume, or a reload
  // while immersive) is done in granted.ts, not by the library: it tried
  // only into a running canvas, which after a reload is never up in time,
  // and failed silently.
  enterGrantedSession: false,
  planeDetection: false,
  meshDetection: false,
  hitTest: false,
  anchors: false,
  bodyTracking: false,
  // Render at the headset's full resolution, not the browser's default
  // below it, and turn off fixed foveation, which blurs everything away from
  // the centre of view. Text is what this room is for.
  // A fingertip presses a key when it is within 1.5 cm of it. The default,
  // 3 cm, fired keys the finger was only passing over.
  hand: { touchPointer: { downRadius: 0.015 } },
  frameBufferScaling: 'high',
  foveation: 0,
})

// This Mac has a WebXR runtime, so the library's own emulator never starts:
// it bails out when a session is already supported. Install one ourselves,
// and only on localhost so the headset keeps its real runtime.
if (location.hostname === 'localhost') {
  const device = new XRDevice(metaQuest3, { stereoEnabled: false })
  // Chrome already has a runtime here (no headset attached), so the polyfill
  // refuses to replace it unless told to. The error is "No XR hardware found."
  device.installRuntime({ forceInstall: true })
  device.installDevUI(DevUI)
}

const status = document.getElementById('status')
// immersive-ar, not immersive-vr: passthrough is only available in AR. The
// room is opaque geometry, so the only real world that shows through is the
// keyboard window (see KeyboardWindow in App.tsx).
document.getElementById('enter')?.addEventListener('click', () => {
  // Everything about this goes to the bridge log too: in the headset the
  // status line beside the button is easy to miss.
  const xr = navigator.xr
  Promise.all([
    xr?.isSessionSupported('immersive-ar').catch(() => false),
    xr?.isSessionSupported('immersive-vr').catch(() => false),
  ]).then(([ar, vr]) =>
    logKey(`enter pressed secure=${window.isSecureContext} xr=${Boolean(xr)} ar=${ar} vr=${vr} active=${Boolean(store.getState().session)}`),
  )
  store
    .enterAR()
    .then((session) => {
      if (!session) {
        const message = 'No session: the room was not ready yet. Try again in a moment.'
        if (status) status.textContent = message
        logKey(`enter: ${message}`)
      }
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
      if (status) status.textContent = message
      logKey(`enter failed: ${message}`)
      console.error(error)
    })
})

// Pairing: the bridge refuses sockets without a key. A browser gets one by
// typing a 4-digit code the Mac shows, once. Ask when there is no key, and
// whenever the bridge says the one we have is not (or no longer) valid.
const pairForm = document.getElementById('pair') as HTMLFormElement | null
const pairInput = document.getElementById('pair-code') as HTMLInputElement | null
const pairSend = document.getElementById('pair-send')
const pairPrompt = document.getElementById('pair-prompt')
let answer: ((digits: string) => void) | undefined
const askToPair = () => {
  if (pairForm) pairForm.hidden = false
  if (status) status.textContent = 'This browser is not paired with the bridge.'
}
// Opened from the VROOM app's QR code: pair with its ticket, then take it
// out of the address so a reload or a bookmark does not carry it.
const ticket = /^#pair=([\w-]+)$/.exec(location.hash)?.[1]
if (ticket) {
  history.replaceState(null, '', location.pathname + location.search)
  if (status) status.textContent = 'Pairing with your Mac…'
  void pairWithTicket(ticket).then((paired) => {
    if (paired) location.reload()
    else {
      askToPair()
      if (status) status.textContent = 'That QR code has expired: scan the new one in the VROOM app, or pair with a code.'
    }
  })
} else if (!pairingCode()) askToPair()
window.addEventListener('vroom-unpaired', askToPair)
document.getElementById('pair-start')?.addEventListener('click', () => {
  if (status) status.textContent = 'Asking the Mac for a code…'
  pairWithCode(
    (message) =>
      new Promise((resolve) => {
        if (pairPrompt) pairPrompt.textContent = message
        if (status) status.textContent = ''
        pairInput!.hidden = false
        pairSend!.hidden = false
        pairInput!.value = ''
        pairInput!.focus()
        answer = resolve
      }),
    (message) => {
      if (status) status.textContent = message
      if (pairPrompt) pairPrompt.textContent = ''
      pairInput!.hidden = true
      pairSend!.hidden = true
    },
  )
    .then(() => location.reload())
    .catch(() => {})
})
pairForm?.addEventListener('submit', (event) => {
  event.preventDefault()
  const digits = pairInput?.value.replace(/\D/g, '') ?? ''
  if (digits.length !== 4 || !answer) return
  answer(digits)
  answer = undefined
})
// Four digits typed is enough; no need to find the OK button in VR.
pairInput?.addEventListener('input', () => {
  if (pairInput.value.replace(/\D/g, '').length === 4) pairForm?.requestSubmit()
})

// A panel flung out of reach in the headset has no way back otherwise.
document.getElementById('reset-layout')?.addEventListener('click', () => {
  resetLayouts()
  location.reload()
})

const send = (text: string) => window.dispatchEvent(new CustomEvent('vroom-input', { detail: text }))

// Bytes a terminal expects for keys that are not printable characters.
const SPECIAL: Record<string, string> = {
  Enter: '\r',
  Backspace: '\x7f',
  Tab: '\t',
  Escape: '\x1b',
  ArrowUp: '\x1b[A',
  ArrowDown: '\x1b[B',
  ArrowRight: '\x1b[C',
  ArrowLeft: '\x1b[D',
  Home: '\x1b[H',
  End: '\x1b[F',
  PageUp: '\x1b[5~',
  PageDown: '\x1b[6~',
  Delete: '\x1b[3~',
  Insert: '\x1b[2~',
}

// Quest Browser does not always fill in `key` (it can be "Unidentified"),
// so fall back to the physical key, then to the legacy key code.
const BY_KEYCODE: Record<number, string> = {
  8: 'Backspace', 9: 'Tab', 13: 'Enter', 27: 'Escape', 33: 'PageUp', 34: 'PageDown',
  35: 'End', 36: 'Home', 37: 'ArrowLeft', 38: 'ArrowUp', 39: 'ArrowRight', 40: 'ArrowDown',
  45: 'Insert', 46: 'Delete',
}
function keyName(event: KeyboardEvent): string {
  if (event.key && event.key !== 'Unidentified') return event.key
  if (event.code && SPECIAL[event.code]) return event.code
  return BY_KEYCODE[event.keyCode] ?? event.key ?? ''
}

function translate(event: KeyboardEvent): string | undefined {
  if (event.metaKey) return undefined // Cmd shortcuts: zoom here, the rest to the browser.
  const key = keyName(event)
  if (event.shiftKey && key === 'Tab') return '\x1b[Z'
  // Shift+Enter: a new line without sending, in Claude Code. Sent as
  // Alt+Enter (ESC CR), which Claude Code reads that way in any terminal;
  // plain Enter would send the prompt.
  if (event.shiftKey && key === 'Enter') return '\x1b\r'
  const special = SPECIAL[key]
  if (special) return event.altKey ? `\x1b${special}` : special
  if (key.length !== 1) return undefined // Shift, F-keys, dead keys.
  if (event.ctrlKey) {
    const code = key.toUpperCase().charCodeAt(0)
    // Ctrl-A..Ctrl-Z and Ctrl-[ \\ ] ^ _ map onto 0x01..0x1f.
    if (code >= 64 && code <= 95) return String.fromCharCode(code - 64)
    if (key === ' ') return '\x00'
    return undefined
  }
  return event.altKey ? `\x1b${key}` : key
}

// Cmd (or Ctrl) with + - 0: text size in the focused panel. On a panel the
// bridge owns (local shell, SSH) that means more or fewer rows and columns;
// on a shared one (tmux, Herdr) the size is everyone's, so the text scales.
function zoomStep(event: KeyboardEvent): number | undefined {
  if (!event.metaKey && !event.ctrlKey) return undefined
  if (event.key === '=' || event.key === '+') return 1
  if (event.key === '-' || event.key === '_') return -1
  if (event.key === '0') return 0
  return undefined
}

const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock'])

// Key diagnostics: what the page receives, written to the bridge's log
// (bridge.py, serve_keylog). Printable keys are logged as "char" only, never
// which character: this may be a password going to an SSH host.
let keylog: WebSocket | undefined
function logKey(line: string) {
  if (!pairingCode()) return
  if (!keylog || keylog.readyState > WebSocket.OPEN) {
    keylog = new WebSocket(withCode(`wss://${location.host}/keylog`))
  }
  const socket = keylog
  if (socket.readyState === WebSocket.OPEN) socket.send(line)
  else socket.addEventListener('open', () => socket.send(line), { once: true })
}
const describe = (key: string) => key || '?'

// XR session lifecycle, to the same log: what the Quest does when the
// headset comes off and goes back on is not documented, so record it.
// The Quest offers the page its session back after a reload while
// immersive, and on Resume: taken at once, attached when the room is up
// (granted.ts).
takeGrantedSessions(store, overlay, logKey)
// Errors in the page, to the bridge's log: on the headset there is no
// console to read, and an error in the render loop leaves the room blank
// (only passthrough) with no other sign.
window.addEventListener('error', (event) => {
  const where = event.filename ? ` at ${event.filename.split('/').pop()}:${event.lineno}:${event.colno}` : ''
  logKey(`page error: ${String(event.message).slice(0, 200)}${where}`)
})
window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason instanceof Error ? `${event.reason.message} ${event.reason.stack?.split('\n')[1]?.trim() ?? ''}` : String(event.reason)
  logKey(`page rejection: ${reason.slice(0, 240)}`)
})
document.addEventListener('visibilitychange', () => logKey(`page ${document.visibilityState}`))
let watched: XRSession | undefined
store.subscribe(({ session }) => {
  if (session === watched) return
  watched = session
  if (!session) {
    logKey('xr no session')
    return
  }
  logKey(`xr session start ${session.visibilityState} features=${(session.enabledFeatures ?? []).join(',')}`)
  session.addEventListener('visibilitychange', () => logKey(`xr visibility ${session.visibilityState}`))
  session.addEventListener('end', () => logKey('xr session end'))
})

// Keys are read from the whole page, not only the text field. The focus
// border is the routing: whichever panel has it gets the keys, whether or
// not the field happens to hold the browser's focus.
window.addEventListener(
  'keydown',
  (event) => {
    // The pairing form is typed into, not a terminal.
    if (event.target instanceof Element && event.target.closest('#pair')) return
    // Cmd+1…9 (or Option+1…9): give that panel the keys. By key position,
    // not character: Option+1 types "¡".
    const digit = /^Digit([1-9])$/.exec(event.code)
    if (digit && (event.metaKey || event.altKey) && !event.ctrlKey) {
      event.preventDefault()
      window.dispatchEvent(new CustomEvent('vroom-panel-number', { detail: Number(digit[1]) }))
      return
    }
    const zoom = zoomStep(event)
    if (zoom !== undefined) {
      event.preventDefault()
      window.dispatchEvent(new CustomEvent('vroom-zoom', { detail: zoom }))
      return
    }
    const bytes = translate(event)
    const target = event.target instanceof Element ? event.target.id || event.target.tagName : '?'
    const outcome = bytes === undefined ? 'ignored' : 'sent'
    // A printable key is logged without its code: `code=KeyP` would give the
    // character away, and this may be a password going to an SSH host.
    if (event.key.length === 1) logKey(`keydown char target=${target} ${outcome}`)
    else logKey(`keydown ${describe(event.key)} code=${event.code || '?'} keyCode=${event.keyCode} target=${target} ${outcome}`)
    if (bytes === undefined) {
      // Tell the focused panel what arrived, so an unmapped key can be
      // reported from inside the headset instead of silently doing nothing.
      if (!event.metaKey && !MODIFIERS.has(event.key)) {
        const note = `key ${event.key || '?'} · code ${event.code || '?'} · ${event.keyCode}`
        window.dispatchEvent(new CustomEvent('vroom-note', { detail: note }))
      }
      return
    }
    event.preventDefault()
    event.stopPropagation()
    send(bytes)
  },
  { capture: true },
)

// The bridge's copy of the room first, so a new address still gets it.
await pullPrefs()
createRoot(document.getElementById('root')!).render(<App store={store} />)
