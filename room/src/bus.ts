import type { ViewAction } from './View'

// One typed channel for the window events the room's modules use to talk to
// each other, instead of untyped CustomEvent names and payload casts at both
// ends. The names on the wire stay `vroom-<name>`.

export type Events = {
  input: string
  focus: string
  zoom: number
  note: string
  'panel-number': number
  keyboard: boolean | undefined
  dictate: string
  view: ViewAction
  unpaired: undefined
}

export function send<K extends keyof Events>(name: K, detail: Events[K]) {
  window.dispatchEvent(new CustomEvent(`vroom-${name}`, { detail }))
}

/** Listen for one event; returns the unsubscribe. */
export function on<K extends keyof Events>(name: K, handler: (detail: Events[K]) => void) {
  const listener = (event: Event) => handler((event as CustomEvent<Events[K]>).detail)
  window.addEventListener(`vroom-${name}`, listener)
  return () => window.removeEventListener(`vroom-${name}`, listener)
}
