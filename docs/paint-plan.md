# Paint plan for the next session

## Starting point

The Effects tab saves an editable draft per layer on this device. Effects run from top to bottom.
Apply writes the visible result as one undoable pixel change and clears the draft. See [Paint effects](plugins.md#paint-effects)
for plugin controls and [the design decisions](decisions.md) for how paint changes reach other devices.

## Suggested priorities

1. **Impasto with dynamic lighting.** Start with a small height field on a test layer. Build height with repeated strokes,
   derive normals and shade under a movable light. Verify that crossing strokes retain ridges and that changing light
   direction leaves pigment intact.
2. **Persistent wet-on-wet painting.** Track moisture, pigment and thickness per pixel across brush lifts.
   Test two overlapping strokes at different drying times. Wet edges should mingle and dry edges should stay sharp.
   Before storing these fields, decide how undo, reopening a picture and edits from another device affect them.
3. **Reaction-diffusion.** Add a seeded generator with feed, kill, diffusion and iteration controls. Test reproducibility,
   cancellation and progress on large selections.
4. **Palette quantization and dithering.** Support an extracted or chosen palette. Compare ordered, Floyd–Steinberg
   and blue noise dithering on a gradient. Verify palette membership and preserve transparency.
5. **Seamless textures.** Add a make-seamless effect and periodic noise options. Check all four edges in tiled view.

## Brush modifier ideas

- Dry brush deposits pigment on canvas peaks according to pressure and paint load.
- A paint reservoir gradually runs out until reloaded.
- Bristles separate and bend with movement.
- Granulation settles pigment into canvas valleys as a wash dries.
- Bloom pushes existing pigment outward when water is added.
- Splatter varies droplet size and distribution with velocity and pressure.
- Color dynamics vary hue, saturation and brightness per dab or stroke.
- Smear moves existing pigment along the stroke.
- Edge darkening concentrates pigment along drying wash boundaries.
- Resist leaves waxed or oily areas less receptive to water.

## Other effect ideas

- **Artistic** — oil painting, pencil sketch, halftone and comic dots, cross-hatching, stained glass,
  sumi-e ink, flow-guided abstraction and posterization.
- **Distortion and stylization** — chromatic aberration, CRT, VHS, pixel sorting, displacement maps,
  liquify, kaleidoscope, polar coordinates and frosted glass.
- **Procedural** — fractal Brownian motion, ridged multifractal noise, domain warping, wood grain,
  marble, clouds, seamless terrain, bricks and tiles.
- **Lighting and materials** — ambient occlusion from height, normal map lighting, roughness maps,
  curvature maps, distance fields, bloom, glow, drop shadows, inner shadows and light rays.
- **Pixel art** — pixel outlines, selective outlines, pixel-perfect rotation and isolated pixel removal.
- **Utility** — color to alpha, replace color, channel mixer, frequency separation, dilation, erosion,
  alpha expansion and contraction, and histogram equalization.

## Longer-term stack work

Explore keeping effects editable after Apply, with per-effect masks, opacity and blend modes.
Define how shared stacks render when a plugin is missing or its version differs. Test built-in and plugin effects
together, including duplicate instances, reordering, hidden entries, undo and export.
