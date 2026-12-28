# Third-Party 3D Model & Code Credits

## Code Attribution

- Sequence signal checks adapt FFmpeg filter settings and interval handling from Hùng Đoàn’s v5 audit-render.ts (6b0795e).

- Software CPU rasterizer core (`core/`) adapted from [`fframes-three-d`](https://github.com/dmtrKovalenko/fframes), Copyright (c) 2025-2026 Dmitriy Kovalenko, licensed under the MIT License.

- Ranking of interface colours in `src/director/recording.ts` follows `analyze-app` of vita-mockup-3d 2.5.0 by Hùng Đoàn (466d55f).
- `assets/guides/storytelling-and-copy.md` builds on the guide of the same name in vita-mockup-3d 2.5.0 by Hùng Đoàn (466d55f).
- `SAME_FRAMING` in `src/director/critique.ts` follows `MONOTONOUS_SHOT_LAYOUT` of vita-mockup-3d 2.5.0 by Hùng Đoàn (466d55f).
- Drawing a phone that stands still once, in version 2.0 scenes, follows the held poses of AI Director by hadatttt (22dfc65).

## Downloaded phone models

All three models below are licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Preserve attribution when redistributing them. Each was centered, scaled and adapted with a planar display UV map and SCREEN_0 material for video replacement.

- [Samsung S26 Ultra](https://sketchfab.com/3d-models/samsung-s26-ultra-7ff228963ea446f39f46a5541f71e352) by Sagar Modi (@modis1761), with credit to Samsung. Adjusted camera glass for the CPU renderer, and gave the back the look of frosted glass.
- [iPhone 18 Pro Max](https://sketchfab.com/3d-models/iphone-18-pro-max-00c7189b1cb84cc79dc4d919400f3f03) by Ranguel. Reoriented the phone, separated the OLED, removed the front overlay and wallpaper, simplified texture maps and adjusted camera and aluminum materials.
- [iPhone Duo Concept](https://sketchfab.com/3d-models/iphone-duo-concept-aa49878c364f434f839ecd783e2f980c) by Ranguel. Unofficial concept. Centered geometry, mapped inner and outer displays, simplified texture maps and adjusted glass; the hinge is animated by this package.

These are unofficial models. Device names and logos belong to their respective owners. The model licenses do not grant trademark rights.

## Fonts

`assets/fonts/` contains four weights of [Be Vietnam Pro](https://github.com/bettergui/BeVietnamPro), Copyright 2021 The Be Vietnam Pro Project Authors, unchanged, from [Google Fonts](https://github.com/google/fonts/tree/beb9d301cb48781efa4443109be639bd0615ab8c/ofl/bevietnampro). They are licensed under the SIL Open Font License 1.1, see [OFL.txt](./assets/fonts/OFL.txt).

## Sequence design references

The moving card and touch interactions were informed by Đạt (hadatttt, feature/cinematic-pack, 6402d6d) and Hùng Đoàn (feature/v3.1-ui-driven-director, a3eed39). This implementation extends the sequence renderer independently.
