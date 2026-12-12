// Gives a panel the keyboard. Keys are read page-wide (main.tsx), so the
// page only needs focus somewhere that is not editable: anything editable
// makes the Quest open its own on-screen keyboard over the room.
export function focusPanel(id: string) {
  // Recorded here, not only by the panels that hear the event, so it holds
  // with any mix of panels open (a browser alone, say).
  document.body.dataset.vroomFocus = id
  window.dispatchEvent(new CustomEvent('vroom-focus', { detail: id }))
  document.getElementById('key-sink')?.focus({ preventScroll: true })
}
