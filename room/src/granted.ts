import type { XRStore } from '@react-three/xr'
import type { WebGLRenderer } from 'three'

// Taking the session back when the Quest offers it: after a reload while
// immersive, and on Resume after the headset was off. The offer arrives as a
// `sessiongranted` event, and the Quest only lets the page take it right
// then: a request made later is refused ("requires user activation"). But
// right then the room is not up yet (after a reload it is still fetching its
// prefs and models), and @react-three/xr can only start a session into a
// running canvas, so its own try failed, silently. So the session is
// requested at once, here, and handed to three.js when the room's renderer
// exists; the store picks it up from three.js's `sessionstart`.

let renderer: WebGLRenderer | undefined
let waiting: XRSession | undefined
let attaching = false
let store: XRStore | undefined
let log: (line: string) => void = () => {}

/** Called by the Canvas once it has its renderer. */
export function rendererReady(gl: WebGLRenderer) {
  renderer = gl
  void attach()
}

/** Set up once, as early as possible, before the room renders. */
export function takeGrantedSessions(xrStore: XRStore, overlay: Element | undefined, logLine: (line: string) => void) {
  store = xrStore
  log = logLine
  navigator.xr?.addEventListener('sessiongranted', () => {
    log('xr sessiongranted')
    if (store?.getState().session) return
    // The same features the store asks for on Enter VR (main.tsx's options).
    const init: XRSessionInit = {
      requiredFeatures: ['local-floor'],
      optionalFeatures: ['hand-tracking', 'layers', 'dom-overlay'],
      ...(overlay ? { domOverlay: { root: overlay } } : {}),
    }
    navigator.xr
      ?.requestSession('immersive-ar', init)
      .then((session) => {
        log('xr granted session taken')
        waiting = session
        session.addEventListener('end', () => {
          if (waiting === session) log('xr granted session ended while waiting for the room')
        })
        keepAlive(session)
        void attach()
      })
      .catch((error: unknown) => log(`xr granted session refused: ${error instanceof Error ? error.message : String(error)}`))
  })
}

// A session that draws no frames is soon ended by the Quest, and the room
// takes a moment to come up. Until it does, draw black frames on a small
// WebGL context of our own; three.js replaces this layer when it takes over.
function keepAlive(session: XRSession) {
  const gl = document.createElement('canvas').getContext('webgl2', { xrCompatible: true })
  if (!gl) return
  let layer: XRWebGLLayer
  try {
    layer = new XRWebGLLayer(session, gl)
    void session.updateRenderState({ baseLayer: layer })
  } catch {
    return
  }
  const frame = () => {
    if (waiting !== session) return // the room has it now
    try {
      gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer)
      gl.clearColor(0, 0, 0, 1)
      gl.clear(gl.COLOR_BUFFER_BIT)
    } catch {
      // A frame not drawn; the next one will be.
    }
    session.requestAnimationFrame(frame)
  }
  session.requestAnimationFrame(frame)
}

async function attach() {
  const session = waiting
  if (!session || !renderer || !store || attaching) return
  attaching = true
  const xr = renderer.xr
  // What the store would have done on Enter VR: listen to this manager, the
  // headset's full resolution, no fixed foveation.
  store.setWebXRManager(xr)
  xr.setFramebufferScaleFactor(XRWebGLLayer.getNativeFramebufferScaleFactor(session))
  xr.setFoveation(0)
  try {
    // The black frames go on until three.js has it: with no frames drawn,
    // the Quest would stall the session, and ends it soon after.
    await xr.setSession(session)
    waiting = undefined
    log('xr granted session attached')
    // Its highest frame rate, as on Enter VR. After attaching, and not
    // waited for: the Quest applies it on a coming frame.
    const rates = session.supportedFrameRates
    if (rates && rates.length > 0) void session.updateTargetFrameRate?.(Math.max(...rates)).catch(() => undefined)
  } catch (error) {
    waiting = undefined
    log(`xr granted session not attached: ${error instanceof Error ? error.message : String(error)}`)
    void session.end()
  } finally {
    attaching = false
  }
}
