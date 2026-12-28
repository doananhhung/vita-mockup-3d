# Cảnh Quay, Góc Máy & Bố Cục Điện Ảnh (`camera-and-shots`, `v5.2.0`)

## 1. Các Hệ Bố Cục Ngang Hàng Cho Nhiều Tỷ Lệ Khung Hình

Đừng nhốt mọi cảnh điện thoại dọc trong một ô nhỏ (`heightRatio: 0.56`) rồi chỉ đặt chữ ở hàng trên (`top_safe`). Hãy **đọc màn hình thật của app rồi chọn và đảo nhịp bố cục** theo đúng nội dung, xem mọi preset dưới đây là công cụ ngang hàng:

- **Mặc định dùng `safeZone: "none"`:** Khung dọc `9:16` tự chừa lề an toàn hợp lý. Chỉ bật `safeZone: "tiktok"` (hoặc `reels`, `shorts`) khi người dùng yêu cầu rõ cần né cụm nút giao diện mạng xã hội.
- **Linh hoạt kết hợp cỡ cảnh, cạnh tràn biên và vị trí chữ đối lập:** Xen kẽ toàn thân rõ nét, cận cảnh tràn mép trên hoặc mép đáy, bố cục nghiêng 3D, cảnh làm mờ DOF để đặt biểu đồ/số liệu, và cảnh nhiều thiết bị (`devices[]`).

| Preset (`framing`) | Tỷ lệ phù hợp | Hình học & Gợi ý phối hợp |
| :--- | :--- | :--- |
| `hero_large` | `9:16` | `centerY: 0.615, heightRatio: 0.74`. Toàn thân lớn dễ đọc UI, hợp nhiều loại micro-FX hoặc chữ đối lập ở `top_safe`. |
| `top_bleed_macro` | `9:16` | `centerY: 0.14, heightRatio: 0.94`. Phóng đại nửa dưới/giữa màn hình, cố ý tràn mép trên, mở vùng `bottom_safe` cho thông điệp hoặc số liệu. |
| `bottom_bleed_hero` | `9:16` | `centerY: 0.72, heightRatio: 0.88`. Tạo chiều sâu mở hoặc kết mạnh mẽ tràn đáy, sạch chữ hoặc chữ gọn ở vùng trên. |
| `bottom_peek` / `top_heavy` | `9:16` | Dùng khi cần vùng chữ cực thoáng hoặc né giao diện mạng xã hội (`safeZone: "tiktok"`). |
| `left_third` / `right_third` | `16:9` / `1:1` / `4:5` | Chia cột sản phẩm và cột chữ (`right_col` / `left_col`), giữ `cameraDistance >= 0.42`. |
| `center` | Mọi tỷ lệ | Dùng cho cảnh thuần 3D không chữ, DOF hậu cảnh mờ hoặc đội hình nhiều máy `devices[]`. |

## 2. Các Góc Quay Điện Ảnh 3D Chuẩn Studio (Cấm Zoom Phẳng 2D)

Tuyệt đối không dựng cảnh zoom cận bằng cách phóng to thẳng góc (`pitch = 0, roll = 0`) rồi dán hộp chữ trắng đè lên màn hình, vì hình sẽ phẳng như ảnh chụp 2D. Dùng trực tiếp các preset điện ảnh có sẵn hoặc công thức `keyframes` tương đương:

| Preset (`motion.preset`) | Bản chất chuyển động 3D | Phối cảnh & Tùy biến | Khi nào dùng |
| :--- | :--- | :--- | :--- |
| `hero_three_quarter` | Máy đứng giữa khung, xoay đằm 3/4 (`yaw: +24 -> +14`, `roll: +5 -> +2.5`, `pitch: -2`), `ease_in_out_sine` | `FOV 36`, chỉnh `yawStartDeg`/`yawEndDeg` hoặc `rollDeg < 0` để đảo chiều | Mở màn hoặc giới thiệu màn hình chính giàu khối 3D. |
| `low_angle_pitch_reveal` | Khởi đầu cực gần đỉnh máy ở góc ngả sâu (`pitch: -58 -> -10`), camera lùi mượt 1 cung `ease_out_cubic` từ `0.132m` ra `0.285m` | `FOV: 44 -> 38`, phối cảnh hình thang sâu, kết thúc đứng giữa khung | Chuyển nhịp từ cảnh mở sang tiết lộ toàn bộ màn hình chính. |
| `diagonal_macro_glide` | Nghiêng chéo 3 trục đồng thời (`pitch: -48 -> -30`, `yaw: +28 -> +17`, `roll: +36 -> +32`), trượt chéo dọc thân máy theo `ease_in_out_sine` | `FOV 42`, đặt `rollDeg < 0` để đảo hướng nghiêng; tăng `glassReflectionIntensity` hợp lý | Cận cảnh nghệ thuật khoe độ dày cạnh titan, nút bấm và tương tác UI. |
| `flat_lay_glide` | Trượt phẳng góc cao qua danh sách và thành phần UI | `cameraDistance` trung bình, hợp nhịp đọc chậm | Cảnh giới thiệu menu, bảng điều khiển hoặc danh sách dài. |
| `dolly_hotspot_zoom` | Tiến thẳng vào `focusRect` đo trên giao diện | Neo `focusRect: [x, y, w, h]` theo `analyze-app` | Nhấn mạnh một thao tác hoặc vùng dữ liệu cụ thể. |
| `parallax_duo_stack` | Xếp lớp nhiều máy có chiều sâu | Kết hợp với `shot.devices[]` (2 đến 4 máy) | So sánh song song hai màn hình hoặc trạng thái trước/sau. |

### Hai Quy Tắc Chuyển Động Mượt Không Khựng

1. **Một cung chuyển động liên tục hoặc `smooth_spline`:** Khi dùng `motion.keyframes[]` cho một cú lia máy liền mạch, chỉ dùng **2 keyframe đầu và cuối** với 1 đường easing (`ease_out_cubic` hoặc `ease_in_out_sine`). Nếu bắt buộc có `>= 3` điểm uốn lượn, dùng `easing: "smooth_spline"` (Catmull-Rom) thay vì nối tiếp nhiều đoạn `ease_out_cubic` làm máy phanh dừng về `0` ở điểm giữa.
2. **Dùng Hard Cut giữa các góc máy 3D:** Khi cắt giữa các góc máy 3D chênh lệch lớn, ưu tiên dùng `transitionIn: { type: "cut" }` sạch theo nhịp nhạc. Không dùng `crossfade` kéo dài vì sẽ tạo bóng ma nhân đôi thân máy.

## 3. Nhịp Quảng Cáo Xen Kẽ 2D & Đa Thiết Bị

Mỗi phần tử trong `shots[]` có thể chọn `kind: "device"`, `kind: "graphic"` (thuần 2D, bỏ qua Bước 1 WASM = `0ms`), hoặc `kind: "footage"` (video quay/Diffusion):

1. **Hook đồ họa hoặc footage:** Nền sạch + chữ kinetic ở `slot: "center"` (hoặc `top_safe`/`bottom_safe` kèm scrim trên footage).
2. **Đội hình nhiều thiết bị (`devices[]`, tối đa 4 máy/cảnh):** Dùng `zIndex` và `viewport` riêng cho cảnh nhiều màn hình hoặc trước/sau.
3. **Đường cong độ mờ ống kính (`blurKeyframes`):** Tạo hiệu ứng lao vào lấy nét (`14 -> 0`) hoặc xóa phông DOF (`0 -> 16`) phía sau lớp đồ họa/dữ liệu.
4. **Căn nhịp nhạc (`beatSync`):** Bật `beatSync: { bpm: <BPM> }` khớp với bản BGM riêng của thương hiệu. Mỗi kịch bản hỗ trợ tối đa `32` cảnh, `64` lớp chữ/đồ họa và `32` hiệu ứng âm thanh (`sfx`).
