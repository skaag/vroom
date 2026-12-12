// VROOM's three services on this Mac (LaunchAgents, room/launchd/): their
// state, and starting, stopping and restarting them. Used by the `vroom`
// command (cli.ts) and the VROOM app (bun/index.ts).
//
// Stop unloads a LaunchAgent until it is started again, or until the next
// login, when launchd loads it as usual.

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'

export type Service = { key: string; name: string; label: string; log: string; what: string }

const HOME = homedir()
export const SERVICES: Service[] = [
  { key: 'page', name: 'Page server', label: 'io.devhost.vroom.page', log: `${HOME}/Library/Logs/vroom-page.log`, what: 'the room itself, on port 31337' },
  { key: 'bridge', name: 'Bridge', label: 'io.devhost.vroom.bridge', log: `${HOME}/Library/Logs/vroom-bridge.log`, what: 'terminals, dictation, iTerm2, the browser' },
  { key: 'windows', name: 'Mac windows', label: 'io.devhost.vroom.windows', log: `${HOME}/Library/Logs/vroom-windows.log`, what: 'Mac windows in the room' },
]
const UID = process.getuid?.() ?? 501
const DOMAIN = `gui/${UID}`
export const UI_PORT = 4740

const plist = (s: Service) => `${HOME}/Library/LaunchAgents/${s.label}.plist`

function launchctl(...args: string[]) {
  const run = spawnSync('/bin/launchctl', args, { encoding: 'utf8' })
  return { ok: run.status === 0, out: `${run.stdout}${run.stderr}`.trim() }
}

export type Status = { key: string; name: string; what: string; loaded: boolean; running: boolean; pid?: number; lastExit?: string }

export function status(s: Service): Status {
  const { ok, out } = launchctl('print', `${DOMAIN}/${s.label}`)
  const base = { key: s.key, name: s.name, what: s.what }
  if (!ok) return { ...base, loaded: false, running: false }
  const pid = /^\s*pid = (\d+)/m.exec(out)?.[1]
  const lastExit = /^\s*last exit code = (.+)$/m.exec(out)?.[1]
  return { ...base, loaded: true, running: /^\s*state = running/m.test(out), pid: pid ? Number(pid) : undefined, lastExit }
}

export function act(action: string, s: Service): string {
  const target = `${DOMAIN}/${s.label}`
  if (!existsSync(plist(s))) return `${s.name}: not installed (${plist(s)} is missing)`
  const loaded = status(s).loaded
  if (action === 'stop') {
    if (!loaded) return `${s.name}: already stopped`
    const r = launchctl('bootout', target)
    return r.ok ? `${s.name}: stopped` : `${s.name}: ${r.out}`
  }
  if (action === 'start' && loaded) {
    const r = launchctl('kickstart', target)
    return r.ok ? `${s.name}: running` : `${s.name}: ${r.out}`
  }
  if (action === 'restart' && loaded) {
    const r = launchctl('kickstart', '-k', target)
    return r.ok ? `${s.name}: restarted` : `${s.name}: ${r.out}`
  }
  // start or restart, not loaded: load it, which starts it.
  const r = launchctl('bootstrap', DOMAIN, plist(s))
  return r.ok ? `${s.name}: started` : `${s.name}: ${r.out}`
}

export function pick(key?: string): Service[] {
  if (!key || key === 'all') return SERVICES
  const found = SERVICES.find((s) => s.key === key)
  if (!found) {
    console.error(`unknown service "${key}": one of ${SERVICES.map((s) => s.key).join(', ')}, or all`)
    process.exit(64)
  }
  return [found]
}

// Where the headset opens the room: this Mac's Bonjour name, and its other
// addresses (the tailnet, say).
export function addresses(): string[] {
  const name = spawnSync('/usr/sbin/scutil', ['--get', 'LocalHostName'], { encoding: 'utf8' }).stdout.trim()
  const list = name ? [`https://${name}.local:31337`] : []
  const ifs = spawnSync('/sbin/ifconfig', [], { encoding: 'utf8' }).stdout
  for (const m of ifs.matchAll(/inet (\d+\.\d+\.\d+\.\d+)/g)) {
    if (!m[1].startsWith('127.')) list.push(`https://${m[1]}:31337`)
  }
  return list
}

export function tail(path: string, lines: number): string {
  if (!existsSync(path)) return ''
  const text = readFileSync(path, 'utf8')
  return text.split('\n').slice(-lines - 1).join('\n')
}
