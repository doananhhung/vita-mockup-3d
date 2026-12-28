# Cảnh Quay, Góc Máy & Bố Cục Điện Ảnh (`camera-and-shots`)

## 1. Bố Cục Mạnh Mẽ & Cận Cảnh Tràn Viền Cho Khung Dọc 9:16 (`v5.1.0`)

Đừng nhốt mọi cảnh điện thoại dọc trong một ô nhỏ (`heightRatio: 0.56`) rồi chỉ đặt chữ ở hàng trên (`top_safe`). Hãy **đọc màn hình thật của app rồi đảo nhịp bố cục** theo đúng nội dung:

- **Mặc định dùng `safeZone: "none"`:** Khung dọc `9:16` tự chừa lề trên `6%` và đáy `8%`. Chỉ bật `safeZone: "tiktok"` (hoặc `reels`, `shorts`) khi người dùng yêu cầu rõ cần né cụm nút giao diện mạng xã hội.
- **Cảnh toàn thân mạnh mẽ (`hero_large` + `top_safe`):** Đặt `framing: "hero_large"` (`viewport: { centerX: 0.5, centerY: 0.615, heightRatio: 0.74 }`). Điện thoại to, sắc nét để đọc trực tiếp từng dòng UI; cực hợp để ghép `ui_popout` (`style: "tactile_card"`, bóng kép không viền neon) + `tap_ripple` (`followPopoutId`).
- **Cảnh cận tràn mép trên (`top_bleed_macro` + `bottom_safe`):** Cố ý đẩy nửa trên điện thoại tràn ra ngoài mép trên (`framing: "top_bleed_macro"`, `viewport: { centerX: 0.5, centerY: 0.14, heightRatio: 0.94 }`) để phóng đại hộp thoại/giá/quyền lợi, mở trống `~39%` đáy cho `badge` + con số lớn + dòng nhấn `*accent*` trong `slot: "bottom_safe"`.
- **Cảnh anh hùng tràn đáy (`bottom_bleed_hero`):** Đặt `framing: "bottom_bleed_hero"` (`centerY: 0.72, heightRatio: 0.88`) để tạo chiều sâu mở/đóng mạnh mẽ.
- **Cảnh thuần sản phẩm không có chữ trên:** Đặt `centerY: 0.50`, `heightRatio: 0.76-0.82` (hoặc `hero_three_quarter`, `diagonal_macro_glide`).

| Tỷ lệ video | Bố cục khuyên dùng | `slot` chữ đi cặp | Ghi chú |
| :--- | :--- | :--- | :--- |
| 9:16 (toàn thân tương tác) | `framing: "hero_large"` (`centerY: 0.615, heightRatio: 0.74`) | `top_safe` | Đủ lớn để đọc UI; ghép `tactile_card` `ui_popout` + `followPopoutId` `tap_ripple`. |
| 9:16 (cận modal / giá / ưu đãi) | `framing: "top_bleed_macro"` (`centerY: 0.14, heightRatio: 0.94`) | `bottom_safe` | Cố ý tràn mép trên, mở đáy ~`39%` cho badge + metric nổi bật. |
| 9:16 (thuần 3D điện ảnh) | `hero_three_quarter`, `low_angle_pitch_reveal`, `diagonal_macro_glide`, `bottom_bleed_hero` | Không chữ hoặc caption ngắn có `edgeScrim` | Không dán hộp chữ trắng (`backdrop`) che giữa màn hình app (`critique` chặn lỗi `MACRO_BACKDROP_OVER_SCREEN` khi màn hình đang nét). |
| 9:16 (TikTok / Reels bắt buộc né nút) | `bottom_peek` / `top_heavy` | `top_safe` / `bottom_safe` | Bật `safeZone: "tiktok"` chỉ khi cần né vùng caption `24%` dưới đáy. |
| 16:9 / 1:1 / 4:5 | `left_third` / `right_third` | `right_col` / `left_col` | Giữ `cameraDistance >= 0.42` để máy không tràn sang cột chữ. |

## 2. Ba Góc Quay Điện Ảnh 3D Chuẩn Studio (Cấm Zoom Phẳng 2D)

Tuyệt đối không dựng cảnh zoom cận bằng cách phóng to thẳng góc (`pitch = 0, roll = 0`) rồi dán hộp chữ trắng đè lên màn hình, vì hình sẽ phẳng như ảnh chụp 2D. Dùng trực tiếp 3 preset điện ảnh có sẵn hoặc công thức `keyframes` tương đương:

| Preset (`motion.preset`) | Bản chất chuyển động 3D | Phối cảnh & Tùy biến | Khi nào dùng |
| :--- | :--- | :--- | :--- |
| `hero_three_quarter` | Máy đứng giữa khung, xoay đằm 3/4 (`yaw: +24 -> +14`, `roll: +5 -> +2.5`, `pitch: -2`), `ease_in_out_sine` | `FOV 36`, chỉnh `yawStartDeg`/`yawEndDeg` hoặc `rollDeg < 0` để đảo chiều | Mở màn hoặc giới thiệu màn hình chính giàu khối 3D. |
| `low_angle_pitch_reveal` | Khởi đầu cực gần đỉnh máy ở góc ngả sâu (`pitch: -58 -> -10`), camera lùi mượt 1 cung `ease_out_cubic` từ `0.132m` ra `0.285m` | `FOV: 44 -> 38`, phối cảnh hình thang sâu hun hút, kết thúc đứng uy nghiêm giữa khung | Chuyển nhịp từ cảnh mở sang tiết lộ toàn bộ màn hình tính năng chính. |
| `diagonal_macro_glide` | Nghiêng chéo 3 trục đồng thời (`pitch: -48 -> -30`, `yaw: +28 -> +17`, `roll: +36 -> +32`), trượt chéo dọc thân máy theo 1 cung `ease_in_out_sine` | `FOV 42`, đặt `rollDeg < 0` để đảo hướng nghiêng; kết hợp `glassReflectionIntensity: 1.2-1.6` để quét vệt sáng kính studio | Cảnh cận cảnh nghệ thuật khoe độ dày cạnh titan, nút bấm và tương tác UI. |

### Hai Quy Tắc Chuyển Động Mượt Không Khựng

1. **Một cung chuyển động liên tục hoặc `smooth_spline`:** Khi dùng `motion.keyframes[]` cho một cú lia máy liền mạch, chỉ dùng **2 keyframe đầu và cuối** với 1 đường easing (`ease_out_cubic` hoặc `ease_in_out_sine`). Nếu bắt buộc có `>= 3` điểm uốn lượn, dùng `easing: "smooth_spline"` (Catmull-Rom $C^1$) thay vì nối tiếp nhiều đoạn `ease_out_cubic` làm máy phanh dừng về `0` ở điểm giữa.
2. **Dùng Hard Cut giữa các góc máy 3D:** Khi cắt giữa `hero_three_quarter`, `low_angle_pitch_reveal`, `diagonal_macro_glide`, hoặc chuyển từ cảnh macro góc nghiêng lớn sang cảnh kết đứng thẳng (`hero_outro` / `bottom_peek`), ưu tiên dùng `transitionIn: { type: "cut" }` sạch theo nhịp nhạc. Không dùng `crossfade` kéo dài giữa hai góc máy 3D chênh lệch lớn vì sẽ tạo bóng ma nhân đôi thân máy.

## 3. Nhịp Quảng Cáo Xen Kẽ 2D & Đa Thiết Bị

Mỗi phần tử trong `shots[]` có thể chọn `kind: "device"` (mặc định) hoặc `kind: "graphic"` (thuần 2D, bỏ qua Bước 1 WASM = `0ms`):

1. **Hook đồ họa (`kind: "graphic"`, 1.5-2.5s):** Nền sạch + chữ kinetic `word_stagger` / `blur_in` ở `slot: "center"` kèm từ khóa nhấn màu `*...*`.
2. **Đội hình nhiều thiết bị (`devices[]`, tối đa 4 máy/cảnh):** Dùng `zIndex` và `viewport` riêng cho cảnh bung quạt 3 máy (Light + Dark mode) hoặc so sánh trước/sau.
3. **Đường cong độ mờ ống kính (`blurKeyframes`):** Tạo hiệu ứng lao vào lấy nét (`14 -> 0` trong `0.35s`) hoặc xóa phông DOF (`0 -> 16`) phía sau thẻ `callout` / `donut_chart`.
4. **Căn nhịp nhạc (`beatSync`):** Bật `beatSync: { bpm: 112-124 }` để mốc cắt khớp nhịp trống. Mỗi kịch bản hỗ trợ tối đa `32` cảnh, `64` lớp chữ/đồ họa và `32` hiệu ứng âm thanh (`sfx`).
