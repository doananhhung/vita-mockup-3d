# Studio M

Scenes using schema 2.0 default to the `studio_m` lighting preset. The midnight_dark theme uses it too. Other named light rigs keep their own lights and environment. The four surface and shadow controls default to true on all v2 rigs. Schema 1.0 keeps its previous rendering path.

```json
{
  "schemaVersion": "2.0",
  "deviceId": "galaxy-s26-ultra",
  "lighting": {
    "preset": "studio_m",
    "effects": { "finish": true, "lens": true, "glass": true, "softShadow": true }
  },
  "shadow": { "mode": "floating", "opacity": 0.52 },
  "glassReflectionIntensity": 0.04,
  "shots": [{ "id": "hero", "durationSec": 3 }]
}
```

Specify any subset of `lighting.effects` on the scene, shot or device. A more specific value wins, even when the light preset changes.

| Control | When enabled | When disabled |
| --- | --- | --- |
| finish | Use the model's calibrated rail and back finish | Use embedded materials on the housing |
| lens | Tune the camera layers and reflections | Keep embedded optical materials |
| glass | Attenuate reflection in the center and retain a sheen near the edges | Use the original Fresnel response |
| softShadow | Adapt the floating shadow to the model and pose | Use the original floating ellipse |

For a perfectly clear UI set `glassReflectionIntensity` to 0. The edge treatment uses display coordinates and cannot detect text. Use `shadow.mode: "none"` to remove shadows. Floor shadows are independent of softShadow. An explicit `shadow.offsetY` sets the shadow plane in scene coordinates.

To reproduce a v2 scene from contrib.1, set the original light preset explicitly (formerly studio_dark if omitted), retain any original lighting overrides and disable all four controls. Regenerate the preview before approving an older project. Existing cache entries will be rebuilt.

## Device profiles

- iPhone 18 Pro Max uses burgundy aluminum, frosted glass and dark optics.
- Galaxy S26 Ultra keeps a cool silver finish. Its numbered material slots are specific to the bundled model.
- iPhone Duo is a concept device. Both displays use the glass treatment. The floating footprint narrows as it closes. Supply a separate coverScreenSegment for portrait content and use foldKeyframes to change the pose.

Use screen segments with fit set to contain when the source aspect differs. The wider Duo interior and the portrait cover have different ratios. The supplied finishes are artistic profiles. Check a real reference before using them to represent a specific retail color.

## Reflections during a turn

The Studio M environment uses wider, dimmer side panels and a softer horizontal falloff to spread specular highlights across more frames. The generator bakes this change into the HDR file. Other environments keep their own lighting. The body and optics profiles apply across lighting presets when the corresponding effects are enabled.

When reviewing a change, compare a full turn with identical camera poses and source media. Check the rear panel as it crosses a light, the camera rings and the Duo flash. Check the display separately with both dark and light content. A change in whole-frame brightness also reflects changes in the projected silhouette.

## Maintenance

Preserve the original GLBs. Review material names, model dimensions and screen UVs before replacing a mesh. Re-run the studio-m and foldable tests. Changing the profile math also requires a cache version change. The six-panel studio environment was generated procedurally. Run `python scripts/build-studio-m.py` with NumPy to regenerate it.
