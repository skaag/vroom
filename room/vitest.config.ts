import { defineConfig } from 'vitest/config'

// Its own config, not vite.config.ts: the dev-server plugins (mkcert, the
// network watcher) have no place in a test run, and the watcher's interval
// keeps the process alive after the tests finish.
export default defineConfig({
  test: { environment: 'node' },
})
