import type { ElectrobunConfig } from 'electrobun'

// VROOM.app: a menu-bar app for VROOM's services (src/bun/index.ts). Its
// window shows the control page it serves itself (src/page.ts), so there is
// no bundled view beyond the menu-bar icon.
export default {
  app: {
    name: 'VROOM',
    identifier: 'io.devhost.vroom.app',
    version: '0.1.0',
  },
  runtime: {
    // It lives in the menu bar: closing the window does not quit it.
    exitOnLastWindowClosed: false,
  },
  build: {
    mainProcess: 'bun',
    bun: {
      entrypoint: 'src/bun/index.ts',
    },
    copy: {
      'assets/tray.png': 'views/assets/tray.png',
      'assets/tray@2x.png': 'views/assets/tray@2x.png',
    },
    mac: {
      bundleCEF: false, // the system's WebKit: a small app
      icons: 'icon.iconset',
    },
  },
} satisfies ElectrobunConfig
