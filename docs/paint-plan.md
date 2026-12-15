# Paint plan for the next session

## Starting point

The Effects tab saves an editable draft per layer on this device. Effects run from top to bottom.
Apply writes the visible result as one undoable pixel change and clears the draft. See [Paint effects](plugins.md#paint-effects)
for plugin controls and [the design decisions](decisions.md) for how paint changes reach other devices.

## Simulation and texture checks

- **Impasto** previews a height field under a movable light. Verify that crossing strokes retain ridges and
  relighting preserves pigment. Height stays local to the editing session. Peers receive the shaded pixels.
- **Persistent wet-on-wet painting** remains future work. Before saving moisture, pigment and thickness,
  decide how undo, reopening a picture and edits from another device affect them.
- **Reaction-diffusion** uses a seed, feed, kill, diffusion and iteration controls. Check cancellation and
  progress on large selections.
- **Palette reduction** uses an extracted or chosen palette. Compare ordered, Floyd–Steinberg and blue noise
  dithering on a gradient. Verify palette membership and transparency.
- **Seamless textures** support both existing pictures and procedural generation. Check all four edges in tiled view.

## Brush modifiers

Keep seven independently combinable modifiers. Group related controls under the modifier that governs them.

### Existing modifiers

- **Mix pigments**. Add a drag control that carries pigment along the stroke. Keep Smudge available for retouching.
- **Wet watercolor**. Let artists control granulation in canvas valleys, blooms when fresh water displaces wet
  pigment, and edge darkening as a wash dries.
- **Dripping paint**. Keep gravity-driven flow independent of watercolor.
- **Canvas texture**. Add a dry brush control. Light pressure or low paint load should leave pigment mainly
  on the peaks of the canvas.

### New modifiers

- **Paint reservoir**. Deplete the brush's paint load as it travels until the artist reloads it.
- **Color dynamics**. Vary hue, saturation and brightness per dab or per stroke.
- **Impasto**. Build up paint thickness with each pass. Use the height field and movable light described
  in priority 1 so the artist can relight the ridges without changing pigment color.

### Related brush work

- Let the Bristle tip bend and separate as the brush moves.
- Extend Spray with velocity and pressure controls for droplet size and scatter. Reuse size jitter and scatter.
- Revisit wax or oil resist with persistent wet-on-wet painting once treated areas can survive brush lifts.

## Effects inventory

- **Style** includes separate Oil painting and Stained glass filters. Sketch covers pencil and cross-hatching.
  Halftone includes comic dots and color screens. Analog display has CRT and VHS modes. Glitch has RGB and
  radial controls. Anisotropic Kuwahara includes a flow-guided abstraction preset.
- **Distortion** includes Pixel sorting, Displacement map, Kaleidoscope, Polar coordinates and Frosted glass.
  Displacement can sample a second layer. Use Warp for interactive liquify.
- **Noise** includes Reaction-diffusion, Organic texture for wood and marble, and Tile pattern for bricks and tiles.
  Simplex noise adds fractal controls and presets for clouds and terrain. Both noise sources support warping and tiling.
- **Lighting** includes Glow with bloom, Shadow, Light rays and Material maps for occlusion and curvature.
  Depth to normal map can also shade height or normal data.
- **Pixel art** includes Palette reduction with posterization and dithering, Outline and Isolated pixel removal.
- **Utility** includes Make seamless, Distance field, Replace color, Channel mixer, Color to alpha,
  Histogram equalization and Morphology for color or alpha expansion and contraction.

Keep pixel-perfect rotation with transforms, frequency separation with layer operations, and sumi-e with brushes.
Defer roughness generation until the editor has material authoring tools.

## Longer-term stack work

Explore keeping effects editable after Apply, with per-effect masks, opacity and blend modes.
Define how shared stacks render when a plugin is missing or its version differs. Test built-in and plugin effects
together, including duplicate instances, reordering, hidden entries, undo and export.
