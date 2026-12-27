# Quy Trình Tương Tác & Dựng Video 3 Bước (`workflow`, `v4.0.0`)

## Giao Thức Đạo Diễn Lai Ưu Tiên UI (Zero-Hint Intent Routing)

Khi người dùng gửi `[clip quay màn hình UI + ảnh sản phẩm/bối cảnh thật + logo]` kèm mô tả ngắn (dù không nhắc chữ "Diffusion" hay "voiceover"), tự động chạy luồng thương mại lai bằng nguyên thủy `v4.0.0`:

1. **Cài gói cục bộ trong Sandbox (`EALLOWREMOTE`):** Tải tệp nén bằng `curl` rồi chạy `npm install --no-audit --no-fund ./vita-mockup-3d.tgz`. Không chạy trần `npm install https://...`.
2. **Kiểm tra mọi tệp đầu vào bằng `inspect`:** Đọc trực tiếp `isImage`, `hasAlphaChannel`, `hasTransparentPixels`, `opaqueCornerUniformity`, `cornerRgb`, `likelyOpaqueCard` và `recommendedLogoAction` (`"ready"` hoặc `"strip_solid_bg_or_match_bg"`). Không tự viết script PIL để kiểm tra nền trong suốt.
3. **Bóc tách UI chuyên sâu:** Chạy `npx vita-mockup-3d analyze-app <clip.mp4> --deep --heatmap ui-heatmap.png` để lấy `cleanEndSec`, `detectedStatusBarArtifacts`, `hotspotUvRect`, `safeTextRegions` và `recommendedPalette`.
4. **Sinh tài nguyên mới tiết kiệm ngân sách:**
   - **1 voiceover liền mạch:** Chạy `analyze-voice <vo.wav>` và `align-voice --audio` vì `transcribe_audio` của Vita Dream Sandbox không trả `words[]`.
   - **1 clip Diffusion tập trung** cho hook mở đầu hoặc cảnh kết (nối match-cut mượt sang cảnh 3D).
   - **1 nhạc nền không lời (BGM)** khớp BPM qua `beatSync`, bật `normalizeLoudness: true` (xuất `48 kHz` stereo).
5. **Dựng cảnh thuần từ hotspot và nguyên thủy:** Dùng `compose-from-app` (bỏ cờ trục để `resolveAdaptiveStoryAxes` tự chọn hoặc truyền `<style> <camera> <text> <fx>`).

## Nguyên Tắc Cứng Về Bảo Toàn Tài Sản Tham Chiếu

> [!IMPORTANT]
> Không bao giờ âm thầm che, làm mờ, xóa hay bóp méo logo thương hiệu/đối tác thật hoặc chi tiết sản phẩm/phương tiện thật trong ảnh tham chiếu do người dùng cung cấp. Ví dụ thực tế: xe Green SM là xe VinFast nên bắt buộc giữ nguyên logo VinFast và chi tiết vô lăng thật.

- **Chỉ tự động làm sạch rác hệ điều hành trên clip quay màn hình:** Dùng `screenPatchRects` cho chấm đỏ ghi màn hình và cắt `endSec <= cleanEndSec` để bỏ thanh Control Center.
- **Chi tiết thẩm mỹ tùy chọn trong ảnh tham chiếu** (như biển số nước ngoài hoặc watermark góc ảnh biên tập): giữ nguyên bản gốc khi xuất video và gửi kèm một gợi ý tùy chọn ngắn gọn sau bàn giao (**post-delivery optional suggestion**) hỏi người dùng có muốn sửa riêng cảnh đó hay không.

## Trình Tự Thực Thi Chuẩn (`v4.0.0`)

1. Chạy `preflight`, `inspect` trên từng ảnh/video và `analyze-app <clip.mp4> --deep --heatmap ui-heatmap.png`.
2. Đọc `guide storytelling-and-copy` và chạy `grammars` nếu cần xem các trục; tra thêm các chủ đề khác theo đúng phần cần chỉnh (`lighting`, `camera-and-shots`, `color-and-background`, `typography`, `audio-and-music`, `recipes`).
3. Khởi tạo `scene.v1.json` (mỗi vòng sửa tăng phiên bản `scene.v2.json`, không ghi đè bản đã duyệt) qua `compose-from-app <clip.mp4> --style <style> --camera-pack <camera> --text-pack <text> --fx-pack <fx> --aspect 9:16 --out scene.v1.json` hoặc bỏ cờ trục để `resolveAdaptiveStoryAxes` tự thích ứng.
4. Khi khớp thời lượng với giọng đọc, đặt `transitionTimingMode: "preserve_total"` (mặc định `"overlap"` rút ngắn tổng thời lượng theo phần chồng cảnh), kiểm tra `timelineSummary`, và ưu tiên `localStartSec`/`localEndSec` theo `shotId` thay vì `startSec`/`endSec` tuyệt đối.
5. Chạy `npx vita-mockup-3d validate scene.v1.json --critique --strict` để bắt sớm 4 mã mới của `v4.0.0` (`OVERLAY_OUTSIDE_SHOT_WINDOW`, `FOOTAGE_TEXT_NO_CONTRAST_GUARD`, `AUDIO_EXCEEDS_VIDEO_DURATION`, `OPAQUE_LOGO_ON_COLORED_BG`) cùng 5 cảnh báo chống đơn điệu.
6. Kiểm tra lưới 3x3 bằng `contact-sheet`, xem cận tọa độ bằng `probe --uv-grid`, duyệt nhanh bằng `--draft`, rồi render thành phẩm MP4.

## Vòng Lặp Tự Kiểm Chứng & So Sánh

1. **Video tham chiếu:** `npx vita-mockup-3d analyze-ref <ref.mp4> --out ref.png`.
2. **Soi 1 khung Full HD kèm lưới UV:** `npx vita-mockup-3d probe --scene scene.v1.json --time <giây> --uv-grid --out probe.png`.
3. **Lập kế hoạch sửa & đối chiếu:** `diff-scene scene.v1.json scene.v2.json` phân loại đúng bước mất cache (`shot.edgeScrims` là `step3_only`; `transitionTimingMode` là `step1`), sau đó `compare <a.mp4> <b.mp4> --out cmp.png --diff-mask` trả điểm SSIM.

## Nguyên Tắc Tái Dùng Bộ Đệm 3 Bước

| Bước | Thành phần quyết định cache | Khi chỉnh sửa |
| :--- | :--- | :--- |
| Bước 1 (3D & Ánh sáng) | Thiết bị, độ phân giải, `viewport` / `framing`, `shots[]` & `devices[]`, góc quay, đèn, bóng, `transitionTimingMode` | Chỉ chạy lại đúng thiết bị/cảnh thay đổi; cảnh `kind: "graphic"` và `kind: "footage"` bỏ qua Bước 1 (`0ms`). |
| Bước 2 (Màn hình & Nền) | Clip màn hình, `screenSegment`, `screenPatchRects`, `screenDimKeyframes`, `screenBlurKeyframes`, `screenRedactRects`, phản chiếu kính, `background`, `backgroundOrbs`, `blurKeyframes`, `opacityKeyframes` | Giữ nguyên Bước 1, chỉ ghép lại Bước 2. |
| Bước 3 (Chữ & Âm thanh) | `overlays` (`localStartSec`/`localEndSec`, `highlightSweep.direction`, `odometer.digitHeightFactor`, `odometer.staggerPerDigit`), `typographyPreset`, `edgeScrims` cấp scene và `shot.edgeScrims`, `transitionIn`, `audio` & `sfx[]` (tối đa `32`), `normalizeLoudness` (`48 kHz` stereo) | Trúng đệm Bước 1 và Bước 2, chỉ chạy Bước 3 trong vài giây. |
