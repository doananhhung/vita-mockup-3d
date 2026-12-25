# Quy Trình Tương Tác & Dựng Video 3 Bước (`workflow`)

## Hai Chế Độ Làm Việc Với Người Dùng

1. **Chế độ hỏi làm rõ 1 vòng (mặc định):** Khi người dùng gửi clip màn hình kèm mô tả ngắn, hỏi gọn 1 vòng tối đa 3 đến 4 câu qua công cụ `Ask to clarify`:
   - Mục tiêu video (giới thiệu tính năng, tải app, ra mắt bản mới).
   - Phong cách hình ảnh (tối giản sáng, công nghệ nền tối, ấm áp, năng động, tài chính tin cậy).
   - Tỷ lệ xuất (9:16 TikTok/Reels/Shorts, 4:5 Feed, 1:1, 16:9).
   - Nhu cầu chữ quảng cáo, nhạc nền và giọng đọc.
2. **Chế độ tự làm thẳng:** Khi người dùng nói rõ "làm luôn đừng hỏi lại" hoặc đã ghi đủ thông tin, chạy `analyze-app <clip.mp4> --out app-map.png`, đọc `guide storytelling-and-copy`, khởi tạo khung đa hồi bằng `compose --theme <recommendedTheme> --blueprint launch_multi_act` (hoặc `feature_macro_dof`) rồi dựng ngay.

## Trình Tự Thực Thi Chuẩn

1. Chạy `npx vita-mockup-3d preflight`, `npx vita-mockup-3d inspect <clip.mp4>` và `npx vita-mockup-3d analyze-app <clip.mp4> --out app-map.png` một lần đầu phiên để xác nhận thời lượng, VFR, bảng màu chủ đạo (`recommendedPalette`) và khoảnh khắc UI chuyển động mạnh nhất (`heroSegmentIndex`).
2. Đọc `npx vita-mockup-3d guide storytelling-and-copy` để chọn 2 đến 3 điểm đắt giá (tránh liệt kê từng tab), sau đó tra thêm chủ đề cần chỉnh (`lighting`, `camera-and-shots`, `color-and-background`, `typography`, `audio-and-music`, `recipes`).
3. Khởi tạo tệp phiên bản `scene.v1.json` từ `compose` (không ghi đè bản đã duyệt; mỗi lần sửa tăng lên `scene.v2.json`, `scene.v3.json`).
4. Chạy `npx vita-mockup-3d validate scene.v1.json --critique` để bắt sớm cả lỗi hình học/tương phản lẫn cảnh báo đơn điệu/trùng hiệu ứng (`MONOTONOUS_SHOT_LAYOUT`, `REPETITIVE_MOTION_PRESET`, `MISSING_VISUAL_VARIETY`, `TEXT_ON_EVERY_SHOT`, `REPETITIVE_OVERLAY_ANIMATION`). Chỉ thêm `--safe-zone tiktok` khi xuất riêng cho TikTok.
5. Xuất lưới 3x3 kiểm tra bằng mắt trước khi render MP4: `npx vita-mockup-3d contact-sheet --scene scene.v1.json --out sheet.v1.png`.
6. Xuất nhanh bản nháp `--draft` khi cần duyệt chuyển động, sau đó xuất MP4 thành phẩm.

## Vòng Lặp Tự Nhận Lỗi & Đối Chiếu Thị Giác (`v2.3.0`)

1. **Khi có video mẫu tham chiếu:** Chạy `npx vita-mockup-3d analyze-ref <ref.mp4> --out ref.png` để trích mốc cắt cảnh, bảng màu và độ sáng từng cảnh trước khi viết JSON.
2. **Khi người dùng báo lỗi ở một mốc giây:** Chạy `npx vita-mockup-3d probe --scene scene.v1.json --time <giây> --out probe.png` để render 1 khung Full HD phủ lưới tọa độ `0.1-0.9` và khung `overlayId` trong dưới 1 giây.
3. **Trước và sau khi vá `scene.v2.json`:** Chạy `npx vita-mockup-3d diff-scene scene.v1.json scene.v2.json` để biết đúng bước cần render lại và danh sách mốc giây cần đối chiếu, rồi chạy `npx vita-mockup-3d compare <a.mp4> <b.mp4> --out cmp.png --diff-mask` để xác minh thay đổi song song kèm điểm SSIM.

## Nguyên Tắc Tái Dùng Bộ Đệm 3 Bước

| Bước | Thành phần quyết định cache | Khi chỉnh sửa |
| :--- | :--- | :--- |
| Bước 1 (3D & Ánh sáng) | Thiết bị, độ phân giải, `viewport` / `framing`, `shots[]` & `devices[]`, góc quay, đèn, bóng | Chỉ chạy lại đúng thiết bị/cảnh thay đổi; cảnh `kind: "graphic"` bỏ qua Bước 1 (`0ms`). |
| Bước 2 (Màn hình & Nền) | Clip màn hình, `screenSegment`, phản chiếu kính, `background`, `backgroundOrbs`, `blurKeyframes`, `opacityKeyframes` | Giữ nguyên Bước 1, chỉ ghép lại Bước 2. |
| Bước 3 (Chữ & Âm thanh) | `overlays` (bao gồm `donut_chart`, `counter`, `callout`, `keyframes` 2D), `typographyPreset`, `edgeScrims`, `transitionIn`, `audio` & `sfx[]` | Trúng đệm Bước 1 và Bước 2, chỉ chạy Bước 3 trong vài giây. |

## Phối Hợp Công Cụ Hệ Sinh Thái Vita

- Tạo ảnh nền bằng `Generate images`, sau đó đưa vào `background.type: "image"` kèm `blur`, `dim`, `vignette`.
- Tạo nhạc nền không lời bằng `Generate music` rồi nối vào `audio.bgm`.
- Tạo giọng đọc tiếng Việt bằng `Generate speech` rồi nối vào `audio.voiceover` (tự bật `ducking` hạ nhạc khi có lời).
