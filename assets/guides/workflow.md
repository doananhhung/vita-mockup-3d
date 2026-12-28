# Quy Trình Tương Tác & Dựng Video Lai Điện Ảnh (`workflow`, `v5.2.0`)

## Giao Thức Đạo Diễn Điện Ảnh Ưu Tiên Chất Lượng (Không Giới Hạn Credit)

Khi người dùng gửi `[clip quay màn hình UI + ảnh sản phẩm/bối cảnh thật + logo]` kèm mô tả ngắn (dù không nhắc chữ "Diffusion", "voiceover" hay "BGM"), tự động chạy luồng thương mại lai chuẩn điện ảnh của `v5.2.0`:

1. **Cài gói cục bộ trong Sandbox (`EALLOWREMOTE`):** Tải tệp nén bằng `curl` rồi chạy `npm install --no-audit --no-fund ./vita-mockup-3d.tgz`. Không chạy trần `npm install https://...`.
2. **Kiểm tra mọi tệp đầu vào bằng `inspect` và làm sạch logo bằng `clean-logo`:** Đọc `isImage`, `hasTransparentPixels`, `likelyOpaqueCard`, `cornerRgb`, `recommendedLogoAction` và `cinemaRecommendation`. Khi logo dính nền đặc, chạy `npx vita-mockup-3d clean-logo logo.png --out logo_rgba.png --min-width 1024`. Không tự viết script PIL.
3. **Bóc tách UI chuyên sâu:** Chạy `npx vita-mockup-3d analyze-app <clip.mp4> --deep --heatmap ui-heatmap.png` để lấy `cleanEndSec`, `detectedStatusBarArtifacts`, `hotspotUvRect`, `safeTextRegions` và `recommendedPalette` (bao gồm cả nhánh `warm_editorial` cho app tông ấm).
4. **Sinh tài nguyên mới chuẩn điện ảnh (không đặt trần credit):**
   - **2 đến 4+ clip Video Diffusion thật (`generate_video`):** Cấm giả lập chuyển động từ ảnh tĩnh bằng `ffmpeg zoompan`, pan-crop hoặc nền mờ pillarbox. Nếu `inspect` báo `cinemaRecommendation: "landscape_or_lowres_photo_recompose_9x16_with_generate_image_then_generate_video"`, chạy 2 bước: `generate_image` khung `9:16` (`role: "subject to preserve"`), soi lại bằng `view`, rồi `generate_video` (`firstFrame`, `generateAudio: false`). Kiểm tra keyframe và sinh lại nếu logo, bao bì, thiết bị hoặc bàn tay bị méo.
   - **1 voiceover liền mạch (`generate_speech`):** Chạy `analyze-voice <vo.mp3>` và `align-voice --text "..." --audio vo.mp3 --out vo-aligned.json` vì `transcribe_audio` của Sandbox không trả `words[]`.
   - **1 nhạc nền không lời (`generate_music`):** Tự sáng tác prompt âm nhạc riêng cho cá tính thương hiệu, khớp BPM qua `beatSync`, bật `normalizeLoudness: true` (`48 kHz` stereo).
5. **Đạo diễn cảnh lai đa clip theo nội dung app:** Khám phá toàn bộ nguyên thủy qua `grammars` và `schema`, rồi tự thiết kế chuỗi cảnh xoay quanh đúng màn hình đắt giá nhất của app (có thể dùng `compose-from-app` với `--footage-hook`, `--footage-cutaway`, `--footage-closing`, `--narrative-arc auto` làm bản nháp khởi đầu). Đa dạng hóa cỡ cảnh, góc 3D, DOF, thiết bị kép và các micro-FX phù hợp dữ liệu thật (`lens_magnifier`, `donut_chart`, `counter`, `route_trace`, `pulse_beacon`, `callout_pointer`, `ui_popout`, `tap_ripple`, `shockwave_ring`).

## Nguyên Tắc Cứng Về Bảo Toàn Tài Sản Tham Chiếu

> [!IMPORTANT]
> Không bao giờ âm thầm che, xóa hay bóp méo logo thương hiệu/đối tác thật hoặc chi tiết sản phẩm thật trong ảnh tham chiếu. Cách bảo toàn đúng là truyền `firstFrame` + `role: "subject to preserve"` vào `generate_image`/`generate_video` và sinh lại nếu take bị lỗi, **không bao giờ bỏ qua Diffusion**.

- **Chỉ tự động làm sạch rác hệ điều hành trên clip quay màn hình:** Dùng `screenPatchRects` cho chấm đỏ ghi màn hình và cắt `endSec <= cleanEndSec`.
- **Kiểm tra tính nhất quán vật lý & trạng thái trên keyframe:** Các bộ phận chuyển động khớp trạng thái đèn/đồng hồ/chỉ báo hiển thị, con số rõ nét, không lẫn điều kiện sáng ngày/đêm giữa các cảnh.
- **Chi tiết thẩm mỹ tùy chọn trong ảnh tham chiếu:** giữ nguyên trong video và gửi gợi ý tùy chọn ngắn gọn sau bàn giao (**post-delivery optional suggestion**).

## Trình Tự Thực Thi Chuẩn (`v5.2.0`)

1. Chạy `preflight`, `inspect` trên từng ảnh/video, `clean-logo` nếu cần và `analyze-app <clip.mp4> --deep --heatmap ui-heatmap.png`.
2. Sinh song song 2 đến 4+ clip `generate_video` (`generate_image` 9:16 trước cho ảnh ngang/độ phân giải thấp), 1 `generate_speech` và 1 `generate_music`.
3. Tự viết `scene.v1.json` (hoặc khởi tạo nháp từ `compose-from-app` rồi tùy biến sâu) với `transitionTimingMode: "preserve_total"`, kiểm tra `timelineSummary`, ưu tiên `localStartSec`/`localEndSec`, `shot.edgeScrims` và `footage.grade`.
4. Chạy `npx vita-mockup-3d validate scene.v1.json --critique --strict` (bắt buộc `0` error, `0` warning gồm cả `FOOTAGE_PILLARBOX_OR_BLUR_PAD`, `FOOTAGE_LOW_RESOLUTION`, `FOOTAGE_SUSPECTED_STATIC_PAN`, `OVERLAY_OUTSIDE_SHOT_WINDOW`, `FOOTAGE_TEXT_NO_CONTRAST_GUARD`, `AUDIO_EXCEEDS_VIDEO_DURATION`, `OPAQUE_LOGO_ON_COLORED_BG`).
5. Xem `contact-sheet`, render bản cuối, rồi chạy `npx vita-mockup-3d audit-render final.mp4 --scene scene.v1.json --out-grid audit-grid.png --interval 1.0`, soi `audit-grid.png` bằng `read`, tách audio và chạy `transcribe_audio` kiểm lời thoại trước khi `finalize`.

## Nguyên Tắc Tái Dùng Bộ Đệm 3 Bước

| Bước | Thành phần quyết định cache | Khi chỉnh sửa |
| :--- | :--- | :--- |
| Bước 1 (3D & Ánh sáng) | Thiết bị, độ phân giải, `viewport` / `framing`, `shots[]` & `devices[]`, góc quay, đèn, bóng, `transitionTimingMode` | Chỉ chạy lại đúng thiết bị/cảnh thay đổi; cảnh `kind: "graphic"` và `kind: "footage"` bỏ qua Bước 1 (`0ms`). |
| Bước 2 (Màn hình & Nền) | Clip màn hình, `screenSegment`, `screenPatchRects`, `screenDimKeyframes`, `screenBlurKeyframes`, `screenRedactRects`, phản chiếu kính, `footage`, `footage.grade`, `background`, `backgroundOrbs` | Giữ nguyên Bước 1, chỉ ghép lại Bước 2. |
| Bước 3 (Chữ & Âm thanh) | `overlays` (`localStartSec`/`localEndSec`, `highlightSweep.direction`, `odometer.digitHeightFactor`, `odometer.staggerPerDigit`), `typographyPreset`, `shot.edgeScrims`, `transitionIn`, `audio` & `sfx[]`, `normalizeLoudness` (`48 kHz` stereo) | Trúng đệm Bước 1 và Bước 2, chỉ chạy Bước 3 trong vài giây. |
