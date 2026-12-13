import { beforeEach, describe, expect, it, vi } from 'vitest'
import { openSocket, savedToken } from '../auth'

class FakeSocket {
  static last: FakeSocket
  url: string
  protocols: string[]
  constructor(url: string, protocols?: string | string[]) {
    this.url = url
    this.protocols = protocols === undefined ? [] : Array.isArray(protocols) ? protocols : [protocols]
    FakeSocket.last = this
  }
}
vi.stubGlobal('WebSocket', FakeSocket)

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => void store.set(key, value),
})

beforeEach(() => store.clear())

describe('openSocket', () => {
  it('opens without a subprotocol when nothing is paired', () => {
    openSocket('wss://host/pty')
    expect(FakeSocket.last.url).toBe('wss://host/pty')
    expect(FakeSocket.last.protocols).toEqual([])
  })

  it('offers the saved key as a subprotocol, never in the URL', () => {
    store.set('vroom.token', 'abc123')
    openSocket('wss://host/pty?x=1')
    expect(FakeSocket.last.url).toBe('wss://host/pty?x=1')
    expect(FakeSocket.last.protocols).toEqual(['abc123'])
  })

  it('reads the key it was given', () => {
    store.set('vroom.token', 'abc123')
    expect(savedToken()).toBe('abc123')
  })
})
