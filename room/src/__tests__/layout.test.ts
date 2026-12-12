import { beforeEach, describe, expect, it, vi } from 'vitest'

// layout.ts keeps its prefs in localStorage and copies them to the bridge;
// the bridge side (sync.ts) is stubbed here.
vi.mock('../sync', () => ({ pushPrefs: vi.fn() }))

import { loadPrefs, resetLayouts, savePrefs } from '../layout'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => void store.set(key, value),
  removeItem: (key: string) => void store.delete(key),
})

beforeEach(() => store.clear())

describe('layout prefs', () => {
  it('returns empty prefs for a panel that was never saved', () => {
    expect(loadPrefs('none')).toEqual({})
  })

  it('merges patches per panel and leaves other panels alone', () => {
    savePrefs('a', { theme: 'Dracula' })
    savePrefs('a', { zoom: 2 })
    savePrefs('b', { visible: true })
    expect(loadPrefs('a')).toEqual({ theme: 'Dracula', zoom: 2 })
    expect(loadPrefs('b')).toEqual({ visible: true })
  })

  it('survives unreadable storage', () => {
    store.set('vroom.panels.v1', '{not json')
    expect(loadPrefs('a')).toEqual({})
    expect(() => savePrefs('a', { zoom: 1 })).not.toThrow()
  })

  it('resets layouts but keeps themes and other prefs', () => {
    savePrefs('a', { layout: { position: [1, 2, 3], yaw: 0.5, scale: 1 }, theme: 'Gruvbox' })
    savePrefs('b', { layout: { position: [0, 0, 0], yaw: 0, scale: 2 }, collapsed: true })
    resetLayouts()
    expect(loadPrefs('a')).toEqual({ theme: 'Gruvbox' })
    expect(loadPrefs('b')).toEqual({ collapsed: true })
  })
})
