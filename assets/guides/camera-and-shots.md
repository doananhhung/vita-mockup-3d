# Cảnh Quay, Góc Máy & Bố Cục Điện Ảnh (`camera-and-shots`)

## Nhịp Quảng Cáo Hiện Đại: Xen Kẽ Cảnh Đồ Họa 2D & Cảnh 3D

Bắt đầu từ `v2.1`, mỗi phần tử trong `shots[]` có thể chọn `kind: "device"` (mặc định, render iPhone 3D) hoặc `kind: "graphic"` (thuần đồ họa 2D, bỏ qua hoàn toàn Bước 1 WASM = `0ms`). Xen kẽ hai loại cảnh hợp với quảng cáo nhịp nhanh. Một cảnh 3D liền mạch cũng được nếu ý tưởng cần. Các kiểu cảnh có thể dùng, không cần đủ hay theo thứ tự:

1. **Hook đồ họa (`kind: "graphic"`, 1.5-2.5 giây):** Nền sạch + chữ kinetic `word_stagger` / `blur_in` đặt ở `slot: "center"` kèm từ khóa nhấn màu `*...*`.
2. **Toàn cảnh trung tâm (`kind: "device"`, `framing: "center"`):** Điện thoại lớn chiếm `60-65%` khung (`cameraDistance: 0.31-0.36`), dùng `easing: "ease_out_back"` để máy bật vào có độ nảy.
3. **Zoom cận cảnh macro nghiêng chéo (`keyframes` / `focus_zoom`):** Áp sát `cameraDistance: 0.17-0.20`, `rollDeg: -26` đến `-18` độ khóa vào tính năng chính. Khi màn hình phủ `>= 85%` chiều ngang và có `edgeScrim` lót mép, có thể đặt phụ đề ngắn ở đáy mà không bị `critiqueScene` chặn.
4. **Cảnh thẻ nổi Pop-out & làm mờ hậu cảnh (`deviceBlurPx`):** Đặt `deviceBlurPx: 10-16` (và `deviceBlurStartSec` nếu muốn máy sắc nét trước rồi mới mờ dần) để tạo chiều sâu trường ảnh (DOF) phía sau thẻ `kind: "callout"` nổi.
5. **Thẻ số liệu & Endcard (`kind: "graphic"`):** Xen các nhịp 1 giây đếm số `kind: "counter"` đổi màu nền liên hoàn, và kết bằng endcard thuần logo + CTA ở `slot: "center"`.

## Ba Cú Máy Dựng Sẵn

| `motion.preset` | Chuyển động | Dùng khi |
| :--- | :--- | :--- |
| `hero_three_quarter` | Cả máy xoay chậm ở góc 3/4 | Mở màn, giới thiệu màn hình chính |
| `low_angle_pitch_reveal` | Từ sát mép trên của máy, camera lùi ra tới khi thấy cả máy | Chuyển từ cảnh mở sang toàn bộ màn hình |
| `diagonal_macro_glide` | Cận cảnh nghiêng chéo, trượt dọc thân máy | Khoe cạnh máy và chi tiết giao diện |

- `rollDeg: -1` đảo chiều cú máy. Khi có `viewport`, máy dừng đúng vị trí và kích thước đó ở cuối cảnh.
- `iphone-duo` khi mở rất rộng: khung 9:16 cần `viewport` với `heightRatio` tối đa `0.32`, khung 1:1 tối đa `0.55`, nếu không hai bên máy bị cắt.
- Dùng `cut` giữa hai góc máy của cùng một điện thoại; `crossfade` làm hiện hai thân máy chồng nhau.
- Tự viết `keyframes` có từ 3 mốc trở lên cho một cú lia: đặt `easing: "smooth_spline"` ở các mốc để camera không khựng lại ở giữa.

## Chọn `framing` Đúng Tỷ Lệ Khung Hình

| Tỷ lệ video | `framing` khuyên dùng | `slot` chữ đi cặp | Ghi chú |
| :--- | :--- | :--- | :--- |
| 9:16 (điện ảnh tự do) | `center` | `top_safe`, `bottom_safe`, `center` hoặc không chữ | Mặc định `safeZone: "none"` chừa lề cân đối `8%` trên, `9%` dưới. |
| 9:16 (TikTok / Reels) | `bottom_peek` / `top_heavy` | `top_safe` / `bottom_safe` | Bật `safeZone: "tiktok"` để tự né vùng caption `24%` dưới đáy. |
| 16:9 / 1:1 / 4:5 | `left_third` / `right_third` | `right_col` / `left_col` | Giữ `cameraDistance >= 0.42` để máy không tràn sang cột chữ. |

## Định Vị Theo Tỷ Lệ Khung Hình (`viewport`) & Ghép Nhiều Thiết Bị (`devices[]`)

Từ `v2.2`, thay vì đoán số mét thủ công cho các preset `framing`, ưu tiên dùng các công cụ nguyên lý sau:

1. **Định vị bằng `viewport: { centerX, centerY, heightRatio }`:** Khai báo tọa độ tâm mong muốn trên khung hình (`0..1`) và chiều cao điện thoại so với khung (ví dụ `heightRatio: 0.72` cho cảnh toàn thân trung tâm). Bộ dựng tự giải khoảng cách camera và độ dịch 3D chính xác trên mọi tỷ lệ (`9:16`, `16:9`, `1:1`) từ kích thước thật của thiết bị và góc nhìn FOV.
2. **Đội hình nhiều thiết bị (`devices[]`, tối đa 4 máy/cảnh):** Mỗi phần tử trong `shot.devices[]` có `id`, `zIndex` (vẽ từ nhỏ đến lớn), `viewport` hoặc `framing`, `motion` (preset hoặc `keyframes` 3D), `screenSegment`, `blurKeyframes` và `opacityKeyframes` riêng. Dùng cho cảnh bung quạt 3 máy (Light + Dark mode), so sánh trước/sau hoặc máy phụ xếp lớp chiều sâu.
3. **Đường cong độ mờ ống kính (`blurKeyframes`):** Thay thế độ mờ tĩnh một chiều bằng mảng `[{ timeSec, value, easing }]`. Có thể làm mờ khi máy lao vào khung (`12 -> 0` trong `0.25s`), kéo xóa phông DOF khi biểu đồ nổi lên (`0 -> 14`), và làm mờ thoát cảnh (`0 -> 16`) với biên bokeh mềm (`applyOpticalBlurRgba`).

## Chuyển Cảnh `xfade`, Easing Lò Xo & Căn Nhịp

- Hỗ trợ 7 kiểu `transitionIn.type`: `cut`, `crossfade`, `slide_up`, `slide_down`, `smooth_left`, `smooth_right`, `zoom_in` (độ dài khuyến nghị `0.22-0.35` giây).
- Dùng `cut` sắc theo nhịp trống khi cắt vào cảnh **macro cận cảnh** hoặc thẻ số liệu đổi màu; dùng `slide_up` / `zoom_in` khi mở màn từ Hook đồ họa sang iPhone 3D.
- Dùng `easing: "ease_out_back"` cho động tác bật vào giàu năng lượng và `ease_out_cubic` / `ease_in_out_sine` cho cảnh trôi êm.
- Bật `beatSync: { bpm: 112-124 }` (hoặc `beatTimesSec`) để mốc cắt khớp nhịp trống. Mỗi kịch bản hỗ trợ tối đa `32` cảnh (`shots`), `64` lớp chữ/đồ họa (`overlays`) và `32` hiệu ứng âm thanh (`sfx`).
