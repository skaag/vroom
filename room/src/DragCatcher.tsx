// While a grab is in progress, a large invisible surface just behind the
// handle. A controller ray swung faster than the panel follows would
// otherwise leave the thin title bar and end the drag. Hands move slower,
// which is why they never hit this. Put it inside a <Handle> and render it
// only while that handle is dragging.
export function DragCatcher({ position = [0, 0, -0.01] as [number, number, number] }) {
  return (
    <mesh position={position}>
      <planeGeometry args={[20, 20]} />
      {/* Hit by rays, never drawn, never in the depth buffer. */}
      <meshBasicMaterial transparent opacity={0} depthWrite={false} colorWrite={false} />
    </mesh>
  )
}
