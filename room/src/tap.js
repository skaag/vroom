// The microphone tap, run in the AudioWorklet (dictate.ts): collects the
// input in 128-sample blocks and hands each to the page.
class Tap extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0] && inputs[0][0]
    if (input) this.port.postMessage(input.slice(0))
    return true
  }
}

registerProcessor('vroom-tap', Tap)
