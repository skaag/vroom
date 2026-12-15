# Quiet desk diorama

A 3D loft-room diorama (tatami room, walnut desk, bonsai, moss garden, grass, hedge, trees),
authored with Sculta-Pipe.

- `quiet-desk.glb` - the full scene as glTF (open in any glTF viewer, three.js, Blender, ...)
- `source/` - the Sculta-Pipe DSL payloads that (re)build the scene, in apply order:
  replay-000 ... replay-033, plus the latest tree-foliage rebuild (`leaf-rebuild.txt`).
  Apply each one with `tools.sculta.eval({ code })` in order to reconstruct the scene.
- `viewer/index.html` - the local three.js viewer used during development
  (serve it next to three.js and the GLB).

The scene source is the DSL, not the GLB: the GLB is the rendered export.
