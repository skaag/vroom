import { execSync } from 'node:child_process'
import { networkInterfaces } from 'node:os'
import { defineConfig } from 'vite'
import type { Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import mkcert from 'vite-plugin-mkcert'

// Every address the headset might open has to be on the certificate.
// The name macOS announces on the local network (Bonjour), e.g. My-Mac.local.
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

// The policy for the built app. Dev is left alone: Vite serves inline
// snippets for HMR that a strict policy would refuse. 'unsafe-inline' for
// styles is what three.js and xterm need for the style attributes they set;
// scripts get no inline exception (the mic worklet is a real file, tap.js).
const CSP = [
  "default-src 'self'",
  // 'wasm-unsafe-eval' only allows WebAssembly compilation, not eval of JS.
  // blob: is troika's text worker, which loads its own module from a blob.
  "script-src 'self' 'wasm-unsafe-eval' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  // blob: for the GLB's embedded textures; 'self' covers the bridge's wss.
  // jsdelivr is troika's font fallback (unicode-font-resolver's codepoint
  // index): the only outside contact the room makes.
  "connect-src 'self' blob: https://cdn.jsdelivr.net",
  // troika lays text out in a worker made from a blob.
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
].join('; ')

function contentSecurity(): Plugin {
  return {
    name: 'vroom-csp',
    apply: 'build',
    transformIndexHtml(html) {
      return html.replace('<head>', `<head>\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`)
    },
  }
}

export default defineConfig({
  plugins: [react(), mkcert({ hosts: hosts() }), followNetwork(), contentSecurity()],
  // main.tsx awaits the bridge's saved prefs before the first render, and the
  // room already needs a modern browser (WebXR). esnext keeps that top-level
  // await instead of failing the build on the default es2020 target.
  build: { target: 'esnext' },
  server: {
    host: true,
    port: 31337,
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
