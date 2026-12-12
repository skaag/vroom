import { withCode } from './auth'

// Dictation: the headset's microphone, transcribed on the Mac (bridge.py,
// serve_dictate, with Whisper). The page cuts speech into phrases at your
// pauses and sends only those, so silence never reaches Whisper, which
// likes to hear "Thank you." in it.

const RATE = 16000
const CHUNK = RATE / 10 // 100 ms
const PRE_ROLL = 3 // chunks kept from before speech starts, so the first word is whole
const PAUSE = 8 // chunks of quiet that end a phrase (800 ms)
const LONGEST = 250 // chunks: a phrase is cut at 25 s, Whisper reads 30 at most

export type DictationState = 'starting' | 'loading' | 'listening' | 'hearing' | 'error'

export type Dictation = { stop: () => void }

// Collects the microphone in 128-sample blocks and hands them to the page.
const WORKLET = `
class Tap extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0] && inputs[0][0]
    if (input) this.port.postMessage(input.slice(0))
    return true
  }
}
registerProcessor('vroom-tap', Tap)
`

export function startDictation(handlers: {
  onState: (state: DictationState, detail?: string) => void
  onPartial: (text: string) => void
  onFinal: (text: string) => void
}): Dictation {
  let stopped = false
  let stream: MediaStream | undefined
  let context: AudioContext | undefined
  const socket = new WebSocket(withCode(`wss://${location.host}/dictate`))
  socket.binaryType = 'arraybuffer'
  handlers.onState('starting')

  socket.addEventListener('message', (event) => {
    const reply = JSON.parse(String(event.data)) as { state?: DictationState; partial?: string; final?: string }
    if (reply.state) handlers.onState(reply.state)
    if (reply.partial !== undefined) handlers.onPartial(reply.partial)
    if (reply.final !== undefined) handlers.onFinal(reply.final)
  })
  socket.addEventListener('close', (event) => {
    if (!stopped) handlers.onState('error', event.reason || 'dictation closed')
    stop()
  })

  const stop = () => {
    if (stopped) return
    stopped = true
    // A phrase in progress is still finished, not thrown away.
    if (socket.readyState === WebSocket.OPEN) {
      socket.send('end')
      setTimeout(() => socket.close(), 4000)
    }
    stream?.getTracks().forEach((track) => track.stop())
    void context?.close()
  }

  void (async () => {
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      })
      if (stopped) return stop()
      // The browser resamples the microphone to 16 kHz, what Whisper wants.
      context = new AudioContext({ sampleRate: RATE })
      const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }))
      await context.audioWorklet.addModule(url)
      URL.revokeObjectURL(url)
      const tap = new AudioWorkletNode(context, 'vroom-tap')
      context.createMediaStreamSource(stream).connect(tap)

      let chunk = new Float32Array(CHUNK)
      let filled = 0
      const before: Float32Array[] = []
      let speaking = false
      let quiet = 0
      let length = 0
      // The room's own noise level, learnt as you go: speech is well above it.
      let floor = 0.01

      const onChunk = (samples: Float32Array) => {
        let sum = 0
        for (const s of samples) sum += s * s
        const level = Math.sqrt(sum / samples.length)
        const loud = level > Math.max(0.015, floor * 3)
        if (!loud) floor = floor * 0.95 + level * 0.05
        if (socket.readyState !== WebSocket.OPEN) return

        if (!speaking) {
          before.push(samples)
          if (before.length > PRE_ROLL) before.shift()
          if (!loud) return
          speaking = true
          quiet = 0
          length = 0
          handlers.onState('hearing')
          for (const earlier of before.splice(0)) socket.send(earlier.buffer)
          return
        }
        socket.send(samples.buffer)
        length += 1
        quiet = loud ? 0 : quiet + 1
        if (quiet >= PAUSE || length >= LONGEST) {
          speaking = false
          socket.send('end')
          handlers.onState('listening')
        }
      }

      tap.port.onmessage = (event: MessageEvent<Float32Array>) => {
        let block = event.data
        while (block.length) {
          const take = Math.min(block.length, CHUNK - filled)
          chunk.set(block.subarray(0, take), filled)
          filled += take
          block = block.subarray(take)
          if (filled === CHUNK) {
            onChunk(chunk)
            chunk = new Float32Array(CHUNK)
            filled = 0
          }
        }
      }
    } catch (error) {
      handlers.onState('error', error instanceof Error ? error.message : 'no microphone')
      stop()
    }
  })()

  return { stop }
}
