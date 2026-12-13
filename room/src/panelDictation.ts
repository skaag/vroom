import { useEffect, useRef, useState, type RefObject } from 'react'
import { on, send } from './bus'
import { startDictation, type Dictation, type DictationState } from './dictate'
import type { TermHandle } from './term'

/** Dictation into one panel: what is said is typed here, phrase by phrase,
 * and Enter is left to you. One panel dictates at a time. */
export function usePanelDictation(id: string, terminal: RefObject<TermHandle | null>, agent: RefObject<string | null | undefined>) {
  // The running capture, if this panel is the one dictating.
  const dictation = useRef<Dictation>(undefined)
  const [hearing, setHearing] = useState<{ state: DictationState; partial: string; detail?: string }>()

  const stop = () => {
    dictation.current?.stop()
    dictation.current = undefined
    setHearing(undefined)
  }

  const toggle = () => {
    if (dictation.current) return stop()
    // One microphone, one panel at a time.
    send('dictate', id)
    let spaced = false
    let lastBreak = false
    dictation.current = startDictation({
      onState: (next, detail) => {
        setHearing((current) => ({ state: next, partial: current?.partial ?? '', detail }))
        if (next === 'error') {
          dictation.current = undefined
          setTimeout(() => setHearing(undefined), 4000)
        }
      },
      onPartial: (partial) => setHearing((current) => current && { ...current, partial }),
      onFinal: (said) => {
        setHearing((current) => current && { ...current, partial: '' })
        if (!said) return
        // "New line" arrives as a line feed (Ctrl+J). Claude Code reads that
        // as a line break in its prompt; a shell would run the line, so
        // anywhere else it is a space. Enter is never pressed.
        const text = agent.current === 'claude' ? said : said.replace(/\n/g, ' ')
        // A space between phrases, as you would type it; none after a line
        // break or before punctuation said on its own ("period").
        const joined = spaced && !lastBreak && !/^[.,!?;:\n]/.test(text) ? ` ${text}` : text
        terminal.current?.send(joined)
        spaced = true
        lastBreak = text.endsWith('\n')
      },
    })
  }

  useEffect(() => {
    // Another panel started dictating: this one stops.
    const off = on('dictate', (other) => {
      if (other !== id && dictation.current) stop()
    })
    return () => {
      off()
      dictation.current?.stop()
    }
    // stop() only touches a ref and setState, so the effect follows the panel.
  }, [id])

  return { hearing, toggle }
}
