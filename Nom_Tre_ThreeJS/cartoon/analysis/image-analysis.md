# Image analysis — Nơm tre (bamboo fish trap)

References: `ref/nom_front.png` (front elevation, 328×390), `ref/nom_brief_front.png` (same object, brief sheet),
`ref/nom_brief_bottom.png` (view up into the open base). Stylized 3D-render look (soft studio light, clean shading).

## Layer 1 — Identification
- Work type: *nơm* — hand-held bell-shaped open-bottom fish trap (bamboo/rattan rod cage). Classification: woven/lashed rod cage, utensil/prop. `primaryDomain`: object. Confidence 0.95.

## Layer 2 — Form & silhouette
- Bounding volume: surface of revolution about the vertical axis (radial symmetry, ~22–24-fold from the ribs). Profile = bell/dome: near-vertical lower walls with slight outward flare at the base, shoulder curving inward above ~55 % height, closing to a narrow neck (Ø ≈ 0.23 × base Ø) at ~83 % height.
- Proportions (from front, base Ø = 1.00 reference): cage height to neck top ≈ 0.95; with top loop handle ≈ 1.15. Base rim Ø ≈ 1.00, widest wall just above rim.
- Open at the bottom (no floor) — confirmed by bottom view; open-lattice, not a closed shell.

## Layer 3 — Decomposition
- Macro: (1) rib cage, (2) horizontal hoop rings, (3) base rim hoop, (4) neck collar, (5) top loop handle.
- Meso: ribs = ~24 vertical rods (round section, Ø ≈ 0.028 base Ø) running from base rim up to the neck collar along the bell profile; hoops = 4 rings at ≈ 20 %, 40 %, 60 %, 76 % height (rod Ø ≈ 0.035); base rim = thicker ring (Ø ≈ 0.055) ; neck collar = stack of 3–4 coiled rattan rings (torus, Ø ≈ 0.04) + one narrower cap ring; loop handle = vertical torus (outer Ø ≈ 0.2 base Ø, tube Ø ≈ 0.045).
- Micro: X-shaped cross-lashings at every rib×hoop crossing; band wraps (short cylindrical bindings, 2–3 turns) on the base rim between ribs; spiral coil texture on collar rings.

## Layer 4 — Spatial relationships
- `<ribs, attached-to, base rim>` butt/overlap on the rim's inner side; `<ribs, converge-into, neck collar>` embed; `<hoops, attached-to, ribs>` overlap on the OUTSIDE of the ribs, lashed (X binding); `<loop handle, above, neck collar>` embed into top ring; `<lashings, wrap, rib×hoop crossings>`.

## Layer 5 — Materials (PBR)
- All parts one material family: dried bamboo/rattan. Dielectric (metalness 0), roughness ≈ 0.45–0.55 (satin, soft specular streak along rods), opaque. Lashings slightly darker and rougher (≈ 0.65). Fine fibre grain along rod length (normal relief, subtle).

## Layer 6 — Color & finish
- Base color warm orange-tan: highlight ≈ #F0B262, mid ≈ #D9963F, shadow ≈ #A8651F (lighting baked in reference; albedo estimate ≈ #D39445). Lashings ≈ #B9772E. Finish: satin.

## Layer 7 — Identity features
1. Bell silhouette with narrow neck (critical).
2. ~24 evenly spaced vertical ribs (critical).
3. 4 horizontal hoops + thick base rim with wraps (critical).
4. Coiled collar + top loop handle (critical).
5. X cross-lashings at crossings (important).

## Layer 8 — Uncertainty
- Back side hidden in front view; assumed radially symmetric (supported by bottom view).
- Exact rib count uncertain (22–24); bottom view shows ~24 → use 24.
- Hoop heights estimated from a single elevation with mild perspective; ±3 % height.
- Inner side of lashings not visible.
