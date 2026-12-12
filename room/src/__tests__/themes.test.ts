import { describe, expect, it } from 'vitest'
import { THEMES, nextTheme, palette, themeNamed } from '../themes'

describe('themes', () => {
  it('finds a theme by name, and falls back to the first', () => {
    expect(themeNamed('Dracula').name).toBe('Dracula')
    expect(themeNamed('nope')).toBe(THEMES[0])
    expect(themeNamed(undefined)).toBe(THEMES[0])
  })

  it('cycles through every theme and wraps', () => {
    let theme = THEMES[0]
    const seen = [theme.name]
    for (let i = 1; i < THEMES.length; i++) {
      theme = nextTheme(theme)
      seen.push(theme.name)
    }
    expect(seen).toEqual(THEMES.map((t) => t.name))
    expect(nextTheme(theme)).toBe(THEMES[0])
  })

  it('builds the 256-colour palette: 16 theme colours, 216 cube, 24 greys', () => {
    const colours = palette(THEMES[0])
    expect(colours).toHaveLength(256)
    expect(colours.slice(0, 16)).toEqual(THEMES[0].ansi)
    expect(colours[16]).toBe('rgb(0,0,0)')
    expect(colours[255]).toBe('rgb(238,238,238)')
  })
})
