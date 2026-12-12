import { execSync } from 'node:child_process'
import { networkInterfaces } from 'node:os'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import mkcert from 'vite-plugin-mkcert'

// Every address the headset might open has to be on the certificate.
// The name macOS announces on the local network (Bonjour), e.g. Vesta-5.local.
// It stays the same when the Mac changes networks, unlike its address.
function bonjourName() {
  try {
    return `${execSync('scutil --get LocalHostName').toString().trim()}.local`
  } catch {
    return undefined
  }
}

function hosts() {
  const names = new Set(['localhost', '127.0.0.1', 'vroom.local'])
  const bonjour = bonjourName()
  if (bonjour) names.add(bonjour)
  if (process.env.VROOM_HOST) names.add(process.env.VROOM_HOST)
  for (const addrs of Object.values(networkInterfaces())) {
    for (const addr of addrs ?? []) {
      if (addr.family === 'IPv4' && !addr.internal) names.add(addr.address)
    }
  }
  return [...names]
}

// Every address the certificate should cover, as it stands now.
const issuedFor = hosts().join(',')

// When the Mac joins another network it gets a new address, and a headset
// opening that address meets a certificate that does not name it. Look
// every 10 s; if the addresses changed, restart, which reissues the
// certificate for the new set.
function followNetwork() {
  return {
    name: 'vroom-follow-network',
    configureServer(server: import('vite').ViteDevServer) {
      const timer = setInterval(() => {
        if (hosts().join(',') === issuedFor) return
        clearInterval(timer)
        server.config.logger.info(`network changed: reissuing the certificate for ${hosts().join(', ')}`)
        void server.restart()
      }, 10_000)
      server.httpServer?.on('close', () => clearInterval(timer))
    },
  }
}

export default defineConfig({
  plugins: [react(), mkcert({ hosts: hosts() }), followNetwork()],
  // main.tsx awaits the bridge's saved prefs before the first render, and the
  // room already needs a modern browser (WebXR). esnext keeps that top-level
  // await instead of failing the build on the default es2020 target.
  build: { target: 'esnext' },
  server: {
    host: true,
    port: 4747,
    proxy: {
      '/pty': { target: 'ws://127.0.0.1:4748', ws: true },
      '/tmux': { target: 'ws://127.0.0.1:4749', ws: true },
      '/herdr': { target: 'ws://127.0.0.1:4750', ws: true },
      '/catalog': { target: 'ws://127.0.0.1:4751', ws: true },
      '/ssh': { target: 'ws://127.0.0.1:4752', ws: true },
      '/pair': { target: 'ws://127.0.0.1:4753', ws: true },
      '/prefs': { target: 'ws://127.0.0.1:4754', ws: true },
      '/keylog': { target: 'ws://127.0.0.1:4755', ws: true },
      '/dictate': { target: 'ws://127.0.0.1:4756', ws: true },
      '/iterm': { target: 'ws://127.0.0.1:4757', ws: true },
      '/browser': { target: 'ws://127.0.0.1:4758', ws: true },
      '/window': { target: 'ws://127.0.0.1:4759', ws: true },
      '/keys': { target: 'ws://127.0.0.1:4760', ws: true },
    },
  },
})
