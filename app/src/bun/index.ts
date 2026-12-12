// The VROOM app: a window and a menu-bar icon for VROOM's three services
// on this Mac. It has a Dock icon and a normal app menu too: a crowded menu
// bar hides overflow icons (behind the notch), and a menu-bar-only app is
// then out of reach, not even quittable.
//
// The menu shows each service's state, with Start / Restart / Stop for all of
// them, the room's address to copy, and "Open VROOM": a window with the
// control page (page.ts), which this app serves on 127.0.0.1. The `vroom`
// command (cli.ts) does the same from a terminal.

import Electrobun, { ApplicationMenu, BrowserWindow, Tray, Utils } from 'electrobun/main'
import { serveControlPage } from '../page'
import { SERVICES, act, addresses, status } from '../services'

const page = serveControlPage()

// The icon is a template image: macOS draws it in the menu bar's own colour.
const tray = new Tray({ title: '', image: 'views://assets/tray.png', template: true, width: 22, height: 22 })

let window: BrowserWindow | undefined

function openWindow() {
  if (window) {
    window.show()
    window.activate()
    return
  }
  window = new BrowserWindow({ title: 'VROOM', url: page, frame: { width: 760, height: 720 } })
  window.on('close', () => {
    window = undefined
  })
}

function refreshMenu() {
  const states = SERVICES.map(status)
  const up = states.filter((s) => s.running).length
  const room = addresses()[0]
  tray.setMenu([
    { type: 'normal', label: up === states.length ? 'VROOM is running' : `VROOM: ${up} of ${states.length} running`, enabled: false },
    ...states.map((s) => ({
      type: 'normal' as const,
      // Coloured: these items are disabled, and macOS greys their text.
      label: `${s.running ? '🟢' : '🔴'}  ${s.name}${s.running ? '' : s.loaded ? ' (not running)' : ' (stopped)'}`,
      enabled: false,
    })),
    { type: 'divider' },
    { type: 'normal', label: 'Open VROOM…', action: 'open' },
    ...(room ? [{ type: 'normal' as const, label: `Copy ${room.replace('https://', '')}`, action: 'copy' }] : []),
    { type: 'divider' },
    { type: 'normal', label: 'Start all', action: 'start', enabled: up < states.length },
    { type: 'normal', label: 'Restart all', action: 'restart' },
    { type: 'normal', label: 'Stop all', action: 'stop', enabled: states.some((s) => s.loaded) },
    { type: 'divider' },
    { type: 'normal', label: 'Quit VROOM app', action: 'quit' },
  ])
}

tray.on('tray-clicked', (event: unknown) => {
  const action = (event as { data?: { action?: string } }).data?.action
  switch (action) {
    case 'open':
      openWindow()
      break
    case 'copy': {
      const room = addresses()[0]
      if (room) Utils.clipboardWriteText(room)
      break
    }
    case 'start':
    case 'restart':
    case 'stop':
      for (const s of SERVICES) act(action, s)
      setTimeout(refreshMenu, 800)
      break
    case 'quit':
      quit()
  }
})

// Only the app: the services keep running.
function quit() {
  tray.remove()
  Utils.quit()
}

ApplicationMenu.setApplicationMenu([
  {
    label: 'VROOM',
    submenu: [
      { label: 'Open VROOM', action: 'open', accelerator: 'o' },
      { type: 'separator' },
      { label: 'Quit VROOM app', action: 'quit', accelerator: 'q' },
    ],
  },
  { label: 'Edit', submenu: [{ role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
  { label: 'Window', submenu: [{ role: 'close' }, { role: 'minimize' }] },
])
ApplicationMenu.on('application-menu-clicked', (event: unknown) => {
  const action = (event as { data?: { action?: string } }).data?.action
  if (action === 'open') openWindow()
  if (action === 'quit') quit()
})
// Clicking the Dock icon (or opening the app again) brings the window back.
Electrobun.events.on('reopen', () => openWindow())
Utils.setDockIconVisible(true)

refreshMenu()
setInterval(refreshMenu, 4000)
openWindow()
