#!/usr/bin/env bun
// The `vroom` command: VROOM's services on this Mac, from a terminal.
//
//   vroom                      status of the three services
//   vroom start|stop|restart [page|bridge|windows]   one, or all three
//   vroom logs [page|bridge|windows]                 follow a log (bridge by default)
//   vroom ui                   the control page, in your browser (this Mac only)
//
// The VROOM app (bun/index.ts) does the same from the menu bar.

import { spawn } from 'node:child_process'
import { serveControlPage } from './page'
import { SERVICES, UI_PORT, act, addresses, pick, status } from './services'

function printStatus() {
  for (const st of SERVICES.map(status)) {
    const state = st.running ? `running (pid ${st.pid})` : st.loaded ? `not running${st.lastExit ? `, last exit ${st.lastExit}` : ''}` : 'stopped'
    console.log(`${st.running ? '●' : '○'} ${st.name.padEnd(12)} ${state.padEnd(28)} ${st.what}`)
  }
  console.log(`\nroom: ${addresses()[0] ?? 'https://<this Mac>.local:31337'}`)
}

const [command = 'status', which] = process.argv.slice(2)
switch (command) {
  case 'status':
    printStatus()
    break
  case 'start':
  case 'stop':
  case 'restart':
    for (const s of pick(which)) console.log(act(command, s))
    break
  case 'logs': {
    const s = pick(which ?? 'bridge')[0]
    spawn('/usr/bin/tail', ['-n', '40', '-F', s.log], { stdio: 'inherit' })
    break
  }
  case 'ui': {
    // The VROOM app serves the same page; if it is running, open that one.
    const running = await fetch(`http://127.0.0.1:${UI_PORT}/api/status`).then((r) => r.ok, () => false)
    const origin = running ? `http://127.0.0.1:${UI_PORT}` : serveControlPage()
    if (running) {
      spawn('/usr/bin/open', [origin], { stdio: 'ignore', detached: true }).unref()
      break
    }
    console.log(`VROOM control page: ${origin}   (Ctrl-C to close it; the services keep running)`)
    spawn('/usr/bin/open', [origin], { stdio: 'ignore', detached: true }).unref()
    break
  }
  default:
    console.log('usage: vroom [status] | start|stop|restart [page|bridge|windows] | logs [page|bridge|windows] | ui')
    process.exit(64)
}
