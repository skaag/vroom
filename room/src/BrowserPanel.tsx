import { Text } from '@react-three/drei'
import { type ThreeEvent } from '@react-three/fiber'
import { Handle, defaultApply, type HandleState } from '@react-three/handle'
import { XRLayer, useXRSessionFeatureEnabled } from '@react-three/xr'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { announceUnpaired, NOT_PAIRED, withCode } from './auth'
import { blitFor } from './blit'
import { DragCatcher } from './DragCatcher'
import { focusPanel } from './focus'
import { useInsetHole } from './hole'
import { loadPrefs, savePrefs, type Layout } from './layout'

// A screen streamed into the room: the room's browser (bridge.py,
// serve_browser), a Chrome on the Mac, or any window on the Mac
// (serve_window). JPEG frames in whenever it changes, pointing and typing
// sent back. A
// harness can drive the same Chrome (chrome-devtools-mcp --browser-url), so
// you can watch an agent work in it.
//
// Point and pinch to click; the keyboard (physical or the room's) types into
// it when it has focus. Title bar: back, reload, url (type an address or a
// search, Enter to go), up and down to scroll, ×.

const WIDTH = 1.28 // metres; the page is 1280 CSS pixels wide, so 1 mm a pixel
const TITLE_H = 0.06
const DEFAULT: Layout = { position: [0, 1.35, -1.45], yaw: 0, scale: 1 }
const LAYERS_ALLOWED = new URLSearchParams(location.search).get('layers') !== 'off'

// One line on the title bar: a long address is cut, not wrapped.
const clip = (text: string, length: number) => (text.length > length ? `${text.slice(0, length - 1)}…` : text)

type Button = { key: string; label: string; w: number; round?: boolean; bg?: string; onPress: () => void }

export function BrowserPanel({
  id,
  url,
  kind = 'browser',
  label,
  onClose,
  number,
}: {
  id: string
  url: string
  /** The room's Chrome, or a window on the Mac (bridge.py, serve_window). */
  kind?: 'browser' | 'window'
  label?: string
  onClose: () => void
  /** Its place among the open panels: Cmd+number gives it the keys. */
  number?: number
}) {
  const frame = useRef<THREE.Group>(null)
  const socket = useRef<WebSocket>(undefined)
  const [view, setView] = useState<[number, number]>([1280, 800])
  const [page, setPage] = useState<{ url?: string; title?: string }>({})
  const [status, setStatus] = useState('connecting')
  const [focused, setFocused] = useState(() => document.body.dataset.vroomFocus === id)
  // Typing an address: the keys go here instead of to the page.
  const [address, setAddress] = useState<string>()
  const addressRef = useRef<string>(undefined)
  addressRef.current = address
  const [dragging, setDragging] = useState(false)
  const [canvas] = useState(() => document.createElement('canvas'))
  const texture = useRef<THREE.CanvasTexture>(null)
  const blit = useMemo(() => blitFor(canvas), [canvas])
  const layers = useXRSessionFeatureEnabled('layers') && LAYERS_ALLOWED
  // The browser is 1 mm a CSS pixel; a Mac window is 1 mm a point.
  const width = kind === 'window' ? view[0] / 1000 : WIDTH
  const height = (width * view[1]) / view[0]
  const lastMove = useRef(0)
  const screenLayer = useRef<THREE.Mesh>(null)
  useInsetHole(screenLayer, width, height, layers)

  const send = (message: object) => {
    if (socket.current?.readyState === WebSocket.OPEN) socket.current.send(JSON.stringify(message))
  }

  useLayoutEffect(() => {
    const group = frame.current
    if (!group) return
    const at = loadPrefs(id).layout ?? DEFAULT
    group.position.set(...at.position)
    group.rotation.set(0, at.yaw, 0)
    group.scale.setScalar(at.scale)
  }, [id])

  useEffect(() => {
    let closed = false
    let retry: ReturnType<typeof setTimeout> | undefined
    const connect = () => {
      const ws = new WebSocket(withCode(url))
      ws.binaryType = 'arraybuffer'
      socket.current = ws
      ws.addEventListener('open', () => setStatus('live'))
      ws.addEventListener('message', (event) => {
        if (typeof event.data === 'string') {
          const info = JSON.parse(event.data) as { viewport?: [number, number]; url?: string; title?: string }
          if (info.viewport) setView(info.viewport)
          setPage((current) => ({
            url: info.url ?? current.url,
            // A new page's title arrives after its address; clear the old one.
            title: info.title ?? (info.url && info.url !== current.url ? '' : current.title),
          }))
          return
        }
        void createImageBitmap(new Blob([event.data as ArrayBuffer], { type: 'image/jpeg' })).then((image) => {
          if (canvas.width !== image.width || canvas.height !== image.height) {
            canvas.width = image.width
            canvas.height = image.height
            texture.current?.dispose()
            blit.map.dispose()
          }
          canvas.getContext('2d')?.drawImage(image, 0, 0)
          image.close()
          if (texture.current) texture.current.needsUpdate = true
          blit.map.needsUpdate = true
        })
      })
      ws.addEventListener('close', (event) => {
        if (closed) return
        if (event.code === NOT_PAIRED) {
          announceUnpaired()
          setStatus('not paired')
          return
        }
        setStatus(event.reason || 'reconnecting')
        retry = setTimeout(connect, 2000)
      })
    }
    connect()
    return () => {
      closed = true
      clearTimeout(retry)
      socket.current?.close()
    }
  }, [url, canvas, blit])

  // Keys: from the physical keyboard or the room's, when this panel has focus.
  useEffect(() => {
    const onFocus = (event: Event) => setFocused((event as CustomEvent<string>).detail === id)
    const onInput = (event: Event) => {
      if (document.body.dataset.vroomFocus !== id) return
      const bytes = (event as CustomEvent<string>).detail
      const typing = addressRef.current
      if (typing === undefined) return send({ type: 'input', text: bytes })
      // Editing the address: Enter goes there, Escape gives up.
      if (bytes === '\r') {
        send({ type: 'navigate', url: typing })
        setAddress(undefined)
      } else if (bytes === '\x1b') setAddress(undefined)
      else if (bytes === '\x7f' || bytes === '\x08') setAddress(typing.slice(0, -1))
      else setAddress(typing + bytes.replace(/[\x00-\x1f]/g, ''))
    }
    window.addEventListener('vroom-focus', onFocus)
    window.addEventListener('vroom-input', onInput)
    return () => {
      window.removeEventListener('vroom-focus', onFocus)
      window.removeEventListener('vroom-input', onInput)
    }
  }, [id])

  const apply = (state: HandleState<unknown>, target: THREE.Object3D) => {
    defaultApply(state, target)
    if (state.first) {
      focusPanel(id)
      setDragging(true)
    }
    if (state.last) {
      setDragging(false)
      savePrefs(id, {
        layout: {
          position: [target.position.x, target.position.y, target.position.z],
          yaw: new THREE.Euler().setFromQuaternion(target.quaternion, 'YXZ').y,
          scale: target.scale.x,
        },
      })
    }
  }

  // Where on the page a pointer is, in the page's CSS pixels.
  const at = (event: ThreeEvent<PointerEvent> | ThreeEvent<MouseEvent>) => {
    const uv = event.uv
    if (!uv) return undefined
    return { x: Math.round(uv.x * view[0]), y: Math.round((1 - uv.y) * view[1]) }
  }
  const mouse = (event: ThreeEvent<PointerEvent>, kind: 'mousePressed' | 'mouseReleased' | 'mouseMoved') => {
    event.stopPropagation()
    const point = at(event)
    if (!point) return
    if (kind === 'mouseMoved') {
      const now = performance.now()
      if (now - lastMove.current < 33) return
      lastMove.current = now
    }
    if (kind === 'mousePressed') focusPanel(id)
    send({ type: 'mouse', event: kind, ...point })
  }
  const screenEvents = {
    onPointerDown: (event: ThreeEvent<PointerEvent>) => mouse(event, 'mousePressed'),
    onPointerUp: (event: ThreeEvent<PointerEvent>) => mouse(event, 'mouseReleased'),
    onPointerMove: (event: ThreeEvent<PointerEvent>) => mouse(event, 'mouseMoved'),
  }

  const scroll = (dy: number) => send({ type: 'wheel', x: view[0] / 2, y: view[1] / 2, dy })
  const pageButtons: Button[] = [
    { key: 'back', label: 'back', w: 0.08, onPress: () => send({ type: 'back' }) },
    { key: 'reload', label: 'reload', w: 0.09, onPress: () => send({ type: 'reload' }) },
    {
      key: 'url',
      label: address === undefined ? 'url' : 'cancel',
      w: 0.08,
      onPress: () => {
        focusPanel(id)
        setAddress(address === undefined ? '' : undefined)
      },
    },
  ]
  const buttons: Button[] = [
    ...(kind === 'browser' ? pageButtons : []),
    { key: 'up', label: 'scroll up', w: 0.13, onPress: () => scroll(-500) },
    { key: 'down', label: 'scroll down', w: 0.15, onPress: () => scroll(500) },
    { key: 'close', label: '×', w: 0.05, round: true, bg: '#8a3a2a', onPress: onClose },
  ]
  const lit = focused
  const bar = lit ? '#f4efe6' : '#3a3228'
  const ink = lit ? '#16130f' : '#f4efe6'
  const titleY = height / 2 + 0.02 + TITLE_H / 2
  const title =
    address !== undefined
      ? `go to: ${address}▏  (Enter to go, Esc to cancel)`
      : kind === 'window'
        ? `${clip(label ?? 'window', 30)}${page.title ? `  ·  ${clip(page.title, 50)}` : ''}${status === 'live' ? '' : `  ·  ${status}`}`
        : `${clip(page.title || 'browser', 40)}  ·  ${clip((page.url ?? '').replace(/^https?:\/\//, ''), 50)}${status === 'live' ? '' : `  ·  ${status}`}`
  let right = width / 2 + 0.02

  return (
    <group ref={frame}>
      <Handle targetRef={frame} apply={apply} scale={false} rotate={{ x: false, y: true, z: false }}>
        <mesh position={[0, titleY, -0.006]}>
          <planeGeometry args={[width + 0.04, TITLE_H]} />
          <meshBasicMaterial color={bar} />
        </mesh>
        {dragging && <DragCatcher position={[0, titleY, -0.02]} />}
      </Handle>
      {number !== undefined && (
        <group position={[-width / 2 + 0.028, titleY, 0.001]}>
          <mesh>
            <circleGeometry args={[0.018, 32]} />
            <meshBasicMaterial color={ink} />
          </mesh>
          <Text position={[0, 0, 0.001]} fontSize={0.02} color={bar} anchorX="center" anchorY="middle">
            {String(number)}
          </Text>
        </group>
      )}
      <Text position={[-width / 2 + (number !== undefined ? 0.056 : 0.01), titleY, 0.001]} fontSize={0.022} color={ink} anchorX="left" anchorY="middle">
        {title}
      </Text>
      {buttons
        .slice()
        .reverse()
        .map((button) => {
          right -= button.w + 0.01
          const x = right + button.w / 2 + 0.005
          return (
            <group
              key={button.key}
              position={[x, titleY, 0.002]}
              onClick={(event) => {
                event.stopPropagation()
                button.onPress()
              }}
            >
              <mesh>
                {button.round ? <circleGeometry args={[(TITLE_H - 0.012) / 2, 32]} /> : <planeGeometry args={[button.w, TITLE_H - 0.012]} />}
                <meshBasicMaterial color={button.bg ?? '#16130f'} />
              </mesh>
              <Text position={[0, 0, 0.001]} fontSize={button.round ? 0.03 : 0.022} color="#f4efe6" anchorX="center" anchorY="middle">
                {button.label}
              </Text>
            </group>
          )
        })}

      <mesh position={[0, 0, -0.012]}>
        <planeGeometry args={[width + 0.04, height + 0.04]} />
        <meshBasicMaterial color={bar} />
      </mesh>
      {layers ? (
        <>
          <XRLayer
            ref={screenLayer}
            scale={[width, height, 1]}
            pixelWidth={canvas.width || view[0]}
            pixelHeight={canvas.height || view[1]}
            dpr={1}
            quality="graphics-optimized"
            customRender={(_target, state) => state.gl.render(blit.scene, blit.camera)}
            pointerEvents="none"
          />
          {/* Pinches are caught by this invisible sheet just in front, not by
              the layer: on the headset, the layer reported none of them. */}
          <mesh position={[0, 0, 0.002]} {...screenEvents}>
            <planeGeometry args={[width, height]} />
            <meshBasicMaterial visible={false} />
          </mesh>
        </>
      ) : (
        <mesh {...screenEvents}>
          <planeGeometry args={[width, height]} />
          <meshBasicMaterial color="#ffffff">
            <canvasTexture ref={texture} attach="map" args={[canvas]} colorSpace={THREE.SRGBColorSpace} />
          </meshBasicMaterial>
        </mesh>
      )}
    </group>
  )
}
