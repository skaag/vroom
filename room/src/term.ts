import { Terminal } from '@xterm/xterm'
import { announceUnpaired, NOT_PAIRED, withCode } from './auth'
import { palette, THEMES, type Theme } from './themes'

// The grid a panel starts with, and the cell it draws. Cells are drawn at
// about 1.5x the pixels a 15 px desktop terminal uses: text in a headset is
// magnified, and a low-resolution texture of it reads as fuzzy.
const COLS = 80
const ROWS = 24
const CHAR_W = 14
const CHAR_H = 27
// DejaVu Sans Mono, served with the page (public/assets/fonts, index.css):
// the free version of the design Menlo was made from, same shapes and the
// same widths. Menlo itself is only on the Mac; the Quest fell back to its
// own monospace, and the panels looked nothing like iTerm2.
// Then the symbol fonts, for what DejaVu Sans Mono lacks (index.css).
const FONT = `23px "VROOM Mono", "VROOM Symbols", "VROOM Symbols 2", "VROOM Math", "VROOM Powerline", Menlo, ui-monospace, monospace`
// One sample character per font, to load each before painting.
const FONT_SAMPLES: [string, string][] = [
  ['23px "VROOM Mono"', 'a'],
  ['23px "VROOM Symbols"', '⏺'],
  ['23px "VROOM Symbols 2"', '※'],
  ['23px "VROOM Math"', '⧉'],
  ['23px "VROOM Powerline"', '\ue0b4'],
]
// Menlo at 23 px has a 26 px line box (21 above the baseline, 5 below).
// Cells are lined up with that box, not with the top of the em square:
// box-drawing lines are designed to span the whole line box, and that is
// what makes them join from one row to the next.
const BASELINE = 21

// Block elements are drawn as rectangles, not glyphs, so meters and bars
// fill their cells exactly. [left, top, width, height] as fractions of a cell.
const BLOCKS: Record<string, [number, number, number, number]> = {
  '█': [0, 0, 1, 1],
  '▀': [0, 0, 1, 0.5],
  '▄': [0, 0.5, 1, 0.5],
  '▌': [0, 0, 0.5, 1],
  '▐': [0.5, 0, 0.5, 1],
  '▔': [0, 0, 1, 0.125],
  '▕': [0.875, 0, 0.125, 1],
}
for (let i = 1; i <= 7; i++) {
  BLOCKS[String.fromCharCode(0x2580 + i)] = [0, 1 - i / 8, 1, i / 8] // ▁ … ▇
  BLOCKS[String.fromCharCode(0x2590 - i)] = [0, 0, i / 8, 1] // ▏ … ▉
}
// Braille (btop's graphs, spinners) is drawn as dots, not from a font: no
// monospace font the Quest can have covers it, and drawn, the dots of a
// graph line up exactly from cell to cell. Bits 0-7 are dots 1-8: dots 1-3
// and 7 down the left column, 4-6 and 8 down the right.
const BRAILLE_DOTS: [number, number][] = [[0, 0], [0, 1], [0, 2], [1, 0], [1, 1], [1, 2], [0, 3], [1, 3]]
function braille(ctx: CanvasRenderingContext2D, bits: number, x: number, y: number) {
  const size = 3
  for (let i = 0; i < 8; i++) {
    if (!(bits & (1 << i))) continue
    const [col, row] = BRAILLE_DOTS[i]
    const dx = x + (col === 0 ? 0.3 : 0.7) * CHAR_W - size / 2
    const dy = y + ((row + 0.5) / 4) * CHAR_H - size / 2
    ctx.fillRect(Math.round(dx), Math.round(dy), size, size)
  }
}

// Each zoom step changes the grid by this factor (Cmd+ fewer, Cmd- more).
const ZOOM_STEP = 1.15
const ZOOM_RANGE = 5

export function gridFor(zoom: number) {
  const factor = ZOOM_STEP ** -zoom
  return { cols: Math.round(COLS * factor), rows: Math.round(ROWS * factor) }
}

export function clampZoom(zoom: number) {
  return Math.max(-ZOOM_RANGE, Math.min(ZOOM_RANGE, zoom))
}

export type TermHandle = {
  canvas: HTMLCanvasElement
  send(data: string): void
  /** Repaint rows that changed since the last call. True if the canvas changed. */
  paint(): boolean
  /** Switch colour scheme. Repaints everything on the next paint(). */
  setTheme(theme: Theme): void
  /**
   * Text size, for a panel whose terminal size the bridge owns (local, SSH):
   * zoom in for fewer, larger rows and columns. Shared panels (tmux, Herdr)
   * follow their pane and ignore this.
   */
  setZoom(zoom: number): void
  /** Start again after the shell or SSH session exited. */
  restart(): void
  exited(): boolean
  dispose(): void
}

export function panelSize(cols: number, rows: number, height: number) {
  return { w: height * (cols * CHAR_W) / (rows * CHAR_H), h: height }
}

function frame(data: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + data.length)
  new DataView(out.buffer).setUint32(0, data.length)
  out.set(data, 4)
  return out
}

type Colours = { fg: string; bg: string; palette: string[] }

function css(color: number, isPalette: boolean, fallback: string, colours: Colours): string {
  if (isPalette) return colours.palette[color] ?? fallback
  if (color === 0) return fallback
  return `#${color.toString(16).padStart(6, '0')}`
}

// xterm's own renderer is a stack of canvases. Sampling one of them gives a
// black panel. The buffer is the terminal; draw that, cell by cell, or a
// full-screen app like btop is a page of uncolored text.
//
// Only cells that changed since the last paint are drawn. btop rewrites its
// screen several times a second, but between two updates it changes a few
// numbers and the edge of each graph. Redrawing every 173x43 cell on every
// write is what made the headset lag.
// Where to draw the cursor this frame, or null for none: hidden by the
// program (btop hides it), scrolled out of view, or the blink's off phase.
function cursorCell(term: Terminal, blinkOn: boolean): { col: number; row: number } | null {
  const buffer = term.buffer.active
  // xterm's public API does not say whether the program hid the cursor
  // (DECTCEM); its core service does.
  const core = (term as unknown as { _core?: { coreService?: { isCursorHidden?: boolean } } })._core
  if (!blinkOn || core?.coreService?.isCursorHidden || buffer.viewportY !== buffer.baseY) return null
  return { col: buffer.cursorX, row: buffer.cursorY }
}

function paint(
  term: Terminal,
  canvas: HTMLCanvasElement,
  cache: string[][],
  colours: Colours,
  cursor: { col: number; row: number } | null,
): boolean {
  const { fg: FG, bg: BG } = colours
  const ctx = canvas.getContext('2d')
  if (!ctx) return false
  ctx.font = FONT
  ctx.textBaseline = 'alphabetic'
  const buffer = term.buffer.active
  const cell = buffer.getNullCell()
  let changed = false
  if (cache.length === 0) {
    // First paint after open or a resize: the margins are not part of any cell.
    ctx.fillStyle = BG
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    changed = true
  }
  for (let row = 0; row < term.rows; row++) {
    const line = buffer.getLine(buffer.viewportY + row)
    const seen = (cache[row] ??= [])
    const y = 4 + row * CHAR_H
    for (let col = 0; col < term.cols; col++) {
      let signature = ''
      if (line) {
        line.getCell(col, cell)
        signature =
          cell.getChars() + '\u0001' + cell.getWidth() + ':' +
          cell.getFgColorMode() + ':' + cell.getFgColor() + ':' +
          cell.getBgColorMode() + ':' + cell.getBgColor() + ':' +
          (cell.isInverse() | (cell.isDim() << 1) | (cell.isInvisible() << 2))
      }
      const isCursor = cursor !== null && row === cursor.row && col === cursor.col
      if (isCursor) signature += '\u0003'  // so the cell redraws when the cursor blinks or moves
      if (seen[col] === signature) continue
      seen[col] = signature
      changed = true

      const x = 8 + col * CHAR_W
      if (!line) {
        ctx.fillStyle = BG
        ctx.fillRect(x, y, CHAR_W, CHAR_H)
        continue
      }
      const width = cell.getWidth()
      if (width === 0) continue // right half of a wide glyph, drawn with its left half
      const chars = cell.getChars()
      let fg = cell.isFgDefault() ? FG : css(cell.getFgColor(), !cell.isFgRGB(), FG, colours)
      let bg = cell.isBgDefault() ? BG : css(cell.getBgColor(), !cell.isBgRGB(), BG, colours)
      if (cell.isInverse()) [fg, bg] = [bg, fg]
      // The cursor: a block, drawn by swapping the cell's colours.
      if (isCursor) [fg, bg] = [bg === BG ? FG : bg, fg === FG ? BG : fg]
      ctx.fillStyle = bg
      ctx.fillRect(x, y, CHAR_W * width, CHAR_H)
      if (!chars || chars === ' ' || cell.isInvisible()) continue
      ctx.fillStyle = fg
      ctx.globalAlpha = cell.isDim() ? 0.6 : 1
      const block = BLOCKS[chars]
      const code = chars.charCodeAt(0)
      if (block) {
        const [bx, by, bw, bh] = block
        ctx.fillRect(x + bx * CHAR_W, y + by * CHAR_H, bw * CHAR_W * width, bh * CHAR_H)
      } else if (code >= 0x2800 && code <= 0x28ff) {
        braille(ctx, code - 0x2800, x, y)
      } else if (chars === '⏺') {
        // Claude Code's bullet. The symbol fonts draw it wider than a cell.
        ctx.beginPath()
        ctx.arc(x + CHAR_W / 2, y + CHAR_H * 0.5, CHAR_W * 0.36, 0, Math.PI * 2)
        ctx.fill()
      } else if (chars === '⎿') {
        // Claude Code's corner under a tool call: from the top of the cell
        // down to its middle, then right to its edge, like box drawing.
        const cx = Math.round(x + CHAR_W / 2) - 1
        const cy = Math.round(y + CHAR_H / 2) - 1
        ctx.fillRect(cx, y, 2, cy - y + 2)
        ctx.fillRect(cx, cy, x + CHAR_W - cx, 2)
      } else if (chars.charCodeAt(0) < 0x7f) {
        ctx.fillText(chars, x, y + BASELINE)
      } else {
        // Box-drawing lines reach ~5 px into the row above, block characters
        // spill a fraction of a pixel all round, and some
        // symbols come from wider fallback fonts. Only changed cells are redrawn,
        // so anything drawn outside a cell would outlive the glyph that drew
        // it. Keep each one inside its own cell.
        ctx.save()
        ctx.beginPath()
        ctx.rect(x, y, CHAR_W * width, CHAR_H)
        ctx.clip()
        // A symbol from a fallback font may be wider than its cell: shrink
        // it to fit, about the cell's middle, rather than cut it off.
        const room = CHAR_W * width
        const drawn = ctx.measureText(chars).width
        if (drawn > room * 1.05) {
          const scale = room / drawn
          const middle = y + CHAR_H * 0.52
          ctx.translate(x, middle)
          ctx.scale(scale, scale)
          ctx.fillText(chars, 0, BASELINE - CHAR_H * 0.52)
        } else {
          ctx.fillText(chars, x, y + BASELINE)
        }
        ctx.restore()
      }
      ctx.globalAlpha = 1
    }
  }
  return changed
}

function fit(term: Terminal, canvas: HTMLCanvasElement, cols: number, rows: number) {
  if (term.cols !== cols || term.rows !== rows) term.resize(cols, rows)
  const width = cols * CHAR_W + 16
  const height = rows * CHAR_H + 8
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width
    canvas.height = height
  }
}

/** What a session host says about a pane besides its screen (Herdr only, for now). */
export type PaneMeta = {
  pane?: string
  agent?: string | null
  status?: string | null
  title?: string | null
}

export function openTerm(
  canvas: HTMLCanvasElement,
  url: string,
  onStatus: (status: string) => void,
  onSize?: (cols: number, rows: number) => void,
  onMeta?: (meta: PaneMeta) => void,
  initialZoom = 0,
  // Herdr's snapshots carry no cursor position; a cursor there would be in
  // the wrong place. Its agents draw their own input caret anyway.
  showCursor = true,
): TermHandle {
  let grid = gridFor(initialZoom)
  canvas.width = grid.cols * CHAR_W + 16
  canvas.height = grid.rows * CHAR_H + 8

  const term = new Terminal({
    cols: grid.cols,
    rows: grid.rows,
    disableStdin: false,
    convertEol: false,
  })
  // Never opened into the page. The buffer is what we draw, and xterm parses
  // without a DOM. Opening it only made xterm render every update into a
  // hidden element, which was pure cost.

  const encoder = new TextEncoder()
  const decoder = new TextDecoder()
  let socket: WebSocket | undefined
  let disposed = false
  let attempt = 0
  // The shell or SSH session ended on its own. Reconnecting by itself would
  // log you straight back in after `exit`, or redial a dead host forever.
  let ended = false

  // Painting happens in the render loop (see paint() on the handle), at most
  // once per frame and only after output arrived. WebXR pauses the page's
  // own requestAnimationFrame, so the render loop is the only clock there is.
  const cache: string[][] = []
  let dirty = true
  let colours: Colours = { fg: THEMES[0].fg, bg: THEMES[0].bg, palette: palette(THEMES[0]) }
  term.onWriteParsed(() => {
    dirty = true
  })
  // Blink, about twice a second, like a desktop terminal.
  let blinkOn = true
  const blink = setInterval(() => {
    blinkOn = !blinkOn
    if (showCursor) dirty = true
  }, 530)
  // Painted before the font arrives, the text would be in a fallback font
  // until something changed; paint it all again once it is here.
  void Promise.all(FONT_SAMPLES.map(([font, text]) => document.fonts.load(font, text).catch(() => []))).then(() => {
    cache.length = 0
    dirty = true
  })
  const resize = (cols: number, rows: number) => {
    fit(term, canvas, cols, rows)
    cache.length = 0
    dirty = true
  }

  const connect = () => {
    if (disposed) return
    onStatus(attempt === 0 ? 'connecting' : 'reconnecting')
    const next = new WebSocket(withCode(url))
    socket = next
    next.binaryType = 'arraybuffer'
    next.addEventListener('open', () => {
      attempt = 0
      onStatus('live')
      term.reset()
      cache.length = 0
      dirty = true
      next.send(frame(encoder.encode(`resize ${grid.cols} ${grid.rows}`)))
    })
    // A frame can arrive split across messages, and one message can hold more
// than one frame. Reading a fixed slice of the first message drops the rest,
// which is the whole first screen of a tmux pane.
    const pending = new Uint8Array(0)
    let buffer = pending
    next.addEventListener('message', (event) => {
      const chunk = new Uint8Array(event.data as ArrayBuffer)
      const joined = new Uint8Array(buffer.length + chunk.length)
      joined.set(buffer)
      joined.set(chunk, buffer.length)
      buffer = joined
      while (buffer.length >= 4) {
        const length = new DataView(buffer.buffer, buffer.byteOffset, 4).getUint32(0)
        if (buffer.length < 4 + length) break
        const text = decoder.decode(buffer.subarray(4, 4 + length))
        if (text.startsWith('VROOM meta ')) {
          try {
            onMeta?.(JSON.parse(text.slice('VROOM meta '.length)) as PaneMeta)
          } catch {
            // A malformed meta frame changes nothing on screen.
          }
          buffer = buffer.subarray(4 + length)
          continue
        }
        // A tmux repaint starts by naming the size the clients agreed on.
        // The panel takes that size before it draws, or a 173-column pane
        // wraps onto an 80-column terminal.
        if (text.startsWith('VROOM size ')) {
          const end = text.indexOf('\n')
          const [, , cols, rows] = text.slice(0, end).split(' ')
          const nextCols = Number(cols)
          const nextRows = Number(rows)
          if (nextCols !== term.cols || nextRows !== term.rows) {
            resize(nextCols, nextRows)
            onSize?.(nextCols, nextRows)
          }
          term.write(text.slice(end + 1))
        } else {
          term.write(text)
        }
        buffer = buffer.subarray(4 + length)
      }
    })
    next.addEventListener('close', (event) => {
      if (disposed || socket !== next) return
      if (event.code === NOT_PAIRED) {
        // Retrying cannot help until this browser is paired.
        onStatus('not paired')
        announceUnpaired()
        return
      }
      if (event.code === 1000 && event.reason === 'process exited') {
        ended = true
        onStatus('exited · pinch to restart')
        return
      }
      attempt += 1
      onStatus('reconnecting')
      setTimeout(connect, Math.min(1000 * attempt, 5000))
    })
    next.addEventListener('error', () => {
      if (socket === next) onStatus('socket failed')
    })
  }
  connect()

  const send = (data: string) => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(frame(encoder.encode(data)))
    else onStatus('not connected')
  }
  term.onData(send)

  return {
    canvas,
    send,
    paint: () => {
      if (!dirty) return false
      dirty = false
      return paint(term, canvas, cache, colours, showCursor ? cursorCell(term, blinkOn) : null)
    },
    restart: () => {
      if (!ended || disposed) return
      ended = false
      attempt = 0
      connect()
    },
    exited: () => ended,
    setZoom: (zoom: number) => {
      grid = gridFor(clampZoom(zoom))
      resize(grid.cols, grid.rows)
      onSize?.(grid.cols, grid.rows)
      if (socket?.readyState === WebSocket.OPEN) {
        socket.send(frame(encoder.encode(`resize ${grid.cols} ${grid.rows}`)))
      }
    },
    setTheme: (theme: Theme) => {
      colours = { fg: theme.fg, bg: theme.bg, palette: palette(theme) }
      cache.length = 0
      dirty = true
    },
    dispose: () => {
      disposed = true
      clearInterval(blink)
      socket?.close()
      term.dispose()
    },
  }
}
