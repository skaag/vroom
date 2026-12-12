// Colour schemes a panel can cycle through. `ansi` is the 16 base colours
// programs pick from (black, red, green, yellow, blue, magenta, cyan, white,
// then the bright versions). The rest of the 256-colour palette is fixed.
export type Theme = {
  name: string
  fg: string
  bg: string
  ansi: string[]
}

export const THEMES: Theme[] = [
  {
    name: 'Vroom',
    fg: '#f4efe6',
    bg: '#16130f',
    ansi: [
      '#000000', '#cd0000', '#00cd00', '#cdcd00', '#0000ee', '#cd00cd', '#00cdcd', '#e5e5e5',
      '#7f7f7f', '#ff0000', '#00ff00', '#ffff00', '#5c5cff', '#ff00ff', '#00ffff', '#ffffff',
    ],
  },
  {
    name: 'Tokyo Night',
    fg: '#c0caf5',
    bg: '#1a1b26',
    ansi: [
      '#15161e', '#f7768e', '#9ece6a', '#e0af68', '#7aa2f7', '#bb9af7', '#7dcfff', '#a9b1d6',
      '#414868', '#f7768e', '#9ece6a', '#e0af68', '#7aa2f7', '#bb9af7', '#7dcfff', '#c0caf5',
    ],
  },
  {
    name: 'Dracula',
    fg: '#f8f8f2',
    bg: '#282a36',
    ansi: [
      '#21222c', '#ff5555', '#50fa7b', '#f1fa8c', '#bd93f9', '#ff79c6', '#8be9fd', '#f8f8f2',
      '#6272a4', '#ff6e6e', '#69ff94', '#ffffa5', '#d6acff', '#ff92df', '#a4ffff', '#ffffff',
    ],
  },
  {
    name: 'Gruvbox',
    fg: '#ebdbb2',
    bg: '#282828',
    ansi: [
      '#282828', '#cc241d', '#98971a', '#d79921', '#458588', '#b16286', '#689d6a', '#a89984',
      '#928374', '#fb4934', '#b8bb26', '#fabd2f', '#83a598', '#d3869b', '#8ec07c', '#ebdbb2',
    ],
  },
  {
    name: 'Solarized',
    fg: '#839496',
    bg: '#002b36',
    ansi: [
      '#073642', '#dc322f', '#859900', '#b58900', '#268bd2', '#d33682', '#2aa198', '#eee8d5',
      '#002b36', '#cb4b16', '#586e75', '#657b83', '#839496', '#6c71c4', '#93a1a1', '#fdf6e3',
    ],
  },
]

export function themeNamed(name: string | undefined): Theme {
  return THEMES.find((theme) => theme.name === name) ?? THEMES[0]
}

export function nextTheme(theme: Theme): Theme {
  return THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length]
}

// The 256-colour palette: this theme's 16, then the standard 6x6x6 colour
// cube and 24 greys that every terminal shares.
export function palette(theme: Theme): string[] {
  const colours = [...theme.ansi]
  const level = (n: number) => (n === 0 ? 0 : 55 + n * 40)
  for (let i = 0; i < 216; i++) {
    colours.push(`rgb(${level(Math.floor(i / 36))},${level(Math.floor(i / 6) % 6)},${level(i % 6)})`)
  }
  for (let i = 0; i < 24; i++) {
    const v = 8 + i * 10
    colours.push(`rgb(${v},${v},${v})`)
  }
  return colours
}
