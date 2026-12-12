// The control page: the room's addresses, each service's state with Start /
// Restart / Stop, and its log. Served on this Mac only (127.0.0.1), and it
// refuses actions posted from any other site. Shown in the VROOM app's
// window, or in a browser by `vroom ui`.
//
// It also shows a QR code that opens the room on the headset already paired
// (pairingQr): the room's address with a ticket from the bridge, good once,
// for 2 minutes.

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import QR from 'qrcode'
import { SERVICES, UI_PORT, act, addresses, pick, status, tail } from './services'

const MASTER_KEY = `${homedir()}/.config/vroom/master.key`
const PAIR_SOCKET = 'ws://127.0.0.1:4753'

/** A ticket from the bridge (bridge.py, serve_pair), asked for with the master key. */
function ticket(): Promise<{ ticket: string; expires: number }> {
  return new Promise((resolve, reject) => {
    let key: string
    try {
      key = readFileSync(MASTER_KEY, 'utf8').trim()
    } catch {
      reject(new Error('no master key: is the bridge installed?'))
      return
    }
    const socket = new WebSocket(PAIR_SOCKET)
    const timer = setTimeout(() => {
      socket.close()
      reject(new Error('the bridge did not answer'))
    }, 3000)
    socket.onopen = () => socket.send(JSON.stringify({ issue: key }))
    socket.onmessage = (event) => {
      clearTimeout(timer)
      socket.close()
      const reply = JSON.parse(String(event.data)) as { ticket?: string; expires?: number; error?: string }
      if (reply.ticket) resolve({ ticket: reply.ticket, expires: reply.expires ?? 120 })
      else reject(new Error(reply.error ?? 'no ticket'))
    }
    socket.onerror = () => {
      clearTimeout(timer)
      reject(new Error('the bridge is not running'))
    }
  })
}

async function pairingQr(which: number) {
  const list = addresses()
  const room = list[which] ?? list[0]
  if (!room) throw new Error('this Mac is not on a network')
  const { ticket: value, expires } = await ticket()
  const svg = await QR.toString(`${room}/#pair=${value}`, { type: 'svg', errorCorrectionLevel: 'M', margin: 2 })
  return { room, svg, expires }
}

/** Serves the control page on this Mac only. Returns its address. */
export function serveControlPage(port = UI_PORT): string {
  const origin = `http://127.0.0.1:${port}`
  Bun.serve({
    hostname: '127.0.0.1', // this Mac only
    port,
    fetch(request) {
      const url = new URL(request.url)
      // Only this page, by this address: a site that points its own name at
      // 127.0.0.1 (DNS rebinding) must not read a pairing ticket from here.
      const host = request.headers.get('host')
      if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return new Response('wrong host', { status: 421 })
      // A page on another site could post here too; only this page may act.
      const from = request.headers.get('origin')
      if (request.method === 'POST' && from && from !== origin) return new Response('not from the control page', { status: 403 })
      if (url.pathname === '/api/qr') {
        if (request.headers.get('sec-fetch-site') === 'cross-site') return new Response('not from the control page', { status: 403 })
        return pairingQr(Number(url.searchParams.get('room') ?? 0) || 0).then(
          (qr) => Response.json(qr, { headers: { 'cache-control': 'no-store' } }),
          (error: Error) => Response.json({ error: error.message }, { status: 503 }),
        )
      }
      if (url.pathname === '/') return new Response(PAGE, { headers: { 'content-type': 'text/html; charset=utf-8' } })
      if (url.pathname === '/api/status') {
        return Response.json({ services: SERVICES.map(status), addresses: addresses() })
      }
      const log = /^\/api\/log\/(\w+)$/.exec(url.pathname)
      if (log) {
        const s = SERVICES.find((x) => x.key === log[1])
        return new Response(s ? tail(s.log, 60) : '', { headers: { 'content-type': 'text/plain; charset=utf-8' } })
      }
      const action = /^\/api\/(start|stop|restart)\/(\w+)$/.exec(url.pathname)
      if (action && request.method === 'POST') {
        // pick() ends the process on an unknown name (fine for the command):
        // check first, so a bad request cannot close the app.
        if (action[2] !== 'all' && !SERVICES.some((x) => x.key === action[2])) return new Response('no such service', { status: 404 })
        const results = pick(action[2]).map((s) => act(action[1], s))
        return Response.json({ results })
      }
      return new Response('not found', { status: 404 })
    },
  })
  return origin
}

const PAGE = `<!doctype html>
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>VROOM</title>
<style>
  :root { --bg: #f4efe6; --card: #fffaf2; --ink: #16130f; --muted: #6b5f4d; --line: #e2d8c6; --ok: #3d6b2a; --off: #9a3a22; --accent: #8a7a52; color-scheme: light; }
  @media (prefers-color-scheme: dark) { :root { --bg: #16130f; --card: #211c16; --ink: #f4efe6; --muted: #a89a82; --line: #3a3228; --ok: #7fb069; --off: #e07a5f; --accent: #c9b787; color-scheme: dark; } }
  body { margin: 0; background: var(--bg); color: var(--ink); font: 15px/1.45 -apple-system, system-ui, sans-serif; }
  main { max-width: 760px; margin: 0 auto; padding: 28px 18px 40px; }
  h1 { font-size: 22px; margin: 0 0 4px; letter-spacing: 0.04em; }
  .sub { color: var(--muted); margin: 0 0 18px; }
  .addr { font: 14px ui-monospace, Menlo, monospace; background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 8px 12px; display: inline-block; cursor: pointer; }
  .addr:hover { border-color: var(--accent); }
  .others { color: var(--muted); font-size: 13px; margin: 6px 0 22px; word-break: break-all; }
  .others span { cursor: pointer; text-decoration: underline dotted; margin-right: 12px; }
  .pairing { display: flex; gap: 18px; align-items: center; background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 14px 16px; margin-bottom: 22px; }
  #qr { width: 168px; height: 168px; flex: none; background: #fff; border-radius: 8px; display: grid; place-items: center; color: #6b5f4d; font-size: 12px; text-align: center; }
  #qr svg { width: 100%; height: 100%; display: block; border-radius: 8px; }
  .pairing h2 { font-size: 15px; margin: 0 0 6px; }
  .pairing p { margin: 0 0 6px; color: var(--muted); font-size: 13px; }
  .all { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 16px; }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 14px 16px; margin-bottom: 12px; }
  .row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
  .dot { width: 10px; height: 10px; border-radius: 50%; background: var(--off); flex: none; }
  .dot.on { background: var(--ok); }
  .name { font-weight: 600; }
  .state { color: var(--muted); font-size: 13px; }
  .what { color: var(--muted); font-size: 13px; width: 100%; margin-top: 2px; }
  .grow { flex: 1; min-width: 120px; }
  button { font: inherit; font-size: 13px; border: 1px solid var(--line); background: var(--bg); color: var(--ink); border-radius: 999px; padding: 5px 13px; cursor: pointer; }
  button:hover { border-color: var(--accent); }
  button:disabled { opacity: 0.45; cursor: default; }
  pre { margin: 10px 0 0; max-height: 220px; overflow: auto; font: 12px/1.4 ui-monospace, Menlo, monospace; background: var(--bg); border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; white-space: pre-wrap; word-break: break-word; }
  .note { color: var(--muted); font-size: 13px; margin-top: 18px; }
  #toast { position: fixed; bottom: 16px; left: 50%; transform: translateX(-50%); background: var(--ink); color: var(--bg); padding: 7px 14px; border-radius: 999px; font-size: 13px; opacity: 0; transition: opacity .2s; pointer-events: none; }
</style>
<main>
  <h1>VROOM</h1>
  <p class="sub">Open the room in the Quest's browser:</p>
  <div class="addr" id="addr" title="Copy">…</div>
  <div class="others" id="others"></div>
  <div class="pairing">
    <div id="qr">…</div>
    <div>
      <h2>Scan to open, already paired</h2>
      <p>On the Quest, open the QR code scanner (Quick controls, or "Hey Meta, open QR code scanner"), or a scanner app such as OpenQR, and point it here.</p>
      <p id="qr-note">Each code works once and only for 2 minutes; a new one appears on its own.</p>
    </div>
  </div>
  <div class="all">
    <button data-act="start" data-svc="all">Start all</button>
    <button data-act="restart" data-svc="all">Restart all</button>
    <button data-act="stop" data-svc="all">Stop all</button>
  </div>
  <div id="list"></div>
  <p class="note">Each service is a LaunchAgent: it starts at login and comes back if it stops by itself. Stop holds until you start it again, or until the next login.</p>
</main>
<div id="toast"></div>
<script>
  const open = new Set()
  let room = 0
  let qrTimer
  async function showQr() {
    clearTimeout(qrTimer)
    const box = document.getElementById('qr')
    try {
      const reply = await (await fetch('/api/qr?room=' + room, { cache: 'no-store' })).json()
      if (reply.error) throw new Error(reply.error)
      box.innerHTML = reply.svg
      box.title = reply.room
      // Renewed a little before it expires, and soon after it is used.
      qrTimer = setTimeout(showQr, Math.max(10, reply.expires - 10) * 1000)
    } catch (error) {
      box.textContent = error.message
      qrTimer = setTimeout(showQr, 5000)
    }
  }
  const toast = (text) => { const t = document.getElementById('toast'); t.textContent = text; t.style.opacity = 1; clearTimeout(t.timer); t.timer = setTimeout(() => (t.style.opacity = 0), 2200) }
  async function act(action, svc) {
    document.querySelectorAll('button').forEach((b) => (b.disabled = true))
    try {
      const reply = await (await fetch('/api/' + action + '/' + svc, { method: 'POST' })).json()
      toast(reply.results.join(' · '))
    } finally {
      setTimeout(refresh, 600)
    }
  }
  async function refresh() {
    const data = await (await fetch('/api/status')).json()
    const [first, ...rest] = data.addresses
    document.getElementById('addr').textContent = first || '(no network)'
    // The other addresses: click one to put it in the QR code instead.
    const others = document.getElementById('others')
    others.textContent = rest.length ? 'also: ' : ''
    rest.forEach((a, i) => { const s = document.createElement('span'); s.textContent = a; s.title = 'Use this address in the QR code'; s.onclick = () => { room = i + 1; showQr() }; others.appendChild(s) })
    const list = document.getElementById('list')
    list.innerHTML = ''
    for (const s of data.services) {
      const card = document.createElement('div')
      card.className = 'card'
      const state = s.running ? 'running · pid ' + s.pid : s.loaded ? 'not running' + (s.lastExit ? ' · last exit ' + s.lastExit : '') : 'stopped'
      card.innerHTML = '<div class="row"><span class="dot' + (s.running ? ' on' : '') + '"></span><span class="name"></span><span class="state grow"></span>' +
        '<button data-act="start">Start</button><button data-act="restart">Restart</button><button data-act="stop">Stop</button><button data-log>Log</button>' +
        '<div class="what"></div></div>'
      card.querySelector('.name').textContent = s.name
      card.querySelector('.state').textContent = state
      card.querySelector('.what').textContent = s.what
      card.querySelector('[data-act="start"]').disabled = s.running
      card.querySelector('[data-act="stop"]').disabled = !s.loaded
      card.querySelectorAll('[data-act]').forEach((b) => (b.onclick = () => act(b.dataset.act, s.key)))
      card.querySelector('[data-log]').onclick = () => { open.has(s.key) ? open.delete(s.key) : open.add(s.key); refresh() }
      if (open.has(s.key)) {
        const pre = document.createElement('pre')
        pre.textContent = await (await fetch('/api/log/' + s.key)).text() || '(empty)'
        card.appendChild(pre)
        pre.scrollTop = pre.scrollHeight
      }
      list.appendChild(card)
    }
    document.querySelectorAll('.all [data-act]').forEach((b) => { b.disabled = false; b.onclick = () => act(b.dataset.act, b.dataset.svc) })
  }
  document.getElementById('addr').onclick = async (e) => { await navigator.clipboard.writeText(e.target.textContent); toast('Copied') }
  refresh()
  setInterval(refresh, 3000)
  showQr()
</script>`
