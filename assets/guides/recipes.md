# 5 Công Thức Dựng Đồng Bộ Theo Ngành Hàng (`recipes`)

Dùng lệnh API `getRecipeTemplate("<id>")` hoặc sao chép cấu trúc dưới đây cho video cực ngắn (`8-9s`). Với video quảng cáo chính `12-22s`, ưu tiên khởi tạo bằng `npx vita-mockup-3d compose --theme <recommendedTheme> --blueprint launch_multi_act` (hoặc `feature_macro_dof`) sau khi chạy `analyze-app` để tránh lặp bố cục slide. Toàn bộ 5 công thức đều đã hiệu chỉnh quầng sáng tách khối cho mẫu máy **Black Titanium**, mặc định `safeZone: "none"`, dùng hard `cut` và vượt qua `critiqueScene` với `0` lỗi, `0` cảnh báo.

| Mã công thức (`id`) | Ngành hàng | Ánh sáng (`lighting.preset`) | Bộ chữ (`typographyPreset`) | Phong cách nền có điểm nhấn |
| :--- | :--- | :--- | :--- | :--- |
| `apple_minimal` | Ứng dụng năng suất, phần cứng, tối giản | `studio_bright` | `minimal_keynote` | Radial studio sáng sạch `[252, 253, 255]` ra `[222, 229, 240]` |
| `fintech_trust` | Ngân hàng số, ví điện tử, đầu tư | `studio_bright` | `editorial_clean` | Bạch kim ánh băng `radial_gradient` + `mesh_gradient`, chữ xanh mực |
| `warm_lifestyle` | Ẩm thực, du lịch, wellness, thời trang | `soft_editorial` | `editorial_serif` | Cát kem ấm `radial_gradient` `[250, 244, 234]` + `mesh_gradient` |
| `tech_dark` | SaaS, AI, công cụ lập trình | `dramatic_rim` | `editorial_clean` | Dark studio có quầng đèn xanh thép `[64, 88, 130]` sau lưng máy |
| `genz_dynamic` | Mạng xã hội, giải trí, mua sắm trẻ | `dual_color_accent` | `bold_campaign` | `mesh_gradient` + `radial_gradient` màu sâu bắt ánh rim xanh-hồng |

## Mẫu Rút Gọn Chuẩn 3 Hồi (`fintech_trust`)

```json
{
  "schemaVersion": "2.0",
  "resolution": { "width": 1080, "height": 1920 },
  "fps": 30,
  "lighting": { "preset": "studio_bright" },
  "typographyPreset": "editorial_clean",
  "beatSync": { "bpm": 112, "offsetSec": 0, "snapMode": "nearest" },
  "screenClip": { "path": "./recording.mp4", "keepAudio": false },
  "shots": [
    {
      "id": "hook",
      "durationSec": 2.6,
      "framing": "bottom_peek",
      "motion": { "preset": "rise_in" },
      "background": { "type": "radial_gradient", "innerRgb": [244, 248, 255], "outerRgb": [204, 217, 236], "centerX": 0.5, "centerY": 0.62, "radius": 0.82 }
    },
    {
      "id": "demo",
      "durationSec": 3.4,
      "framing": "bottom_peek",
      "motion": { "preset": "tilt_settle" },
      "transitionIn": { "type": "crossfade", "durationSec": 0.3 },
      "background": { "type": "mesh_gradient", "topLeftRgb": [232, 240, 252], "topRightRgb": [214, 228, 246], "bottomLeftRgb": [240, 245, 252], "bottomRightRgb": [200, 216, 238] }
    },
    {
      "id": "cta",
      "durationSec": 2.2,
      "framing": "top_heavy",
      "motion": { "preset": "hero_outro" },
      "background": { "type": "radial_gradient", "innerRgb": [244, 248, 255], "outerRgb": [204, 217, 236], "centerX": 0.5, "centerY": 0.38, "radius": 0.82 }
    }
  ],
  "overlays": [
    { "id": "h1", "kind": "headline", "slot": "top_safe", "shotId": "hook", "text": "Chuyển tiền quốc tế\ntrong ba giây", "colorRgb": [12, 20, 36] },
    { "id": "s1", "kind": "subheadline", "slot": "top_safe", "shotId": "hook", "text": "Phí minh bạch, tỷ giá thực từng phút.", "colorRgb": [58, 72, 94] },
    { "id": "h2", "kind": "headline", "slot": "top_safe", "shotId": "demo", "text": "Một chạm cho\nmọi hóa đơn", "colorRgb": [12, 20, 36] },
    { "id": "cta1", "kind": "cta_pill", "slot": "bottom_safe", "shotId": "cta", "text": "Mở tài khoản miễn phí", "accentRgb": [12, 24, 48], "colorRgb": [248, 250, 252] }
  ]
}
```

## Khung Phối Cảnh Đa Hồi Kiểu Apple Launch (`v2.2.0` Composable Blueprint)

Khi dựng quảng cáo 15-30 giây nhịp cao cho bất kỳ ngành app nào (fintech, sức khỏe, học tập, ẩm thực, SaaS), lắp ghép tự do 6 đến 9 hồi sau từ các nguyên thủy của `v2.2.0` thay vì sao chép cứng một mẫu cố định:

| Hồi | Loại cảnh & Nguyên thủy chính | Vai trò kể chuyện |
| :--- | :--- | :--- |
| **1. Hook đồ họa (2-3s)** | `kind: "graphic"`, `backgroundOrbs[]`, `headline` `160-196px` (`blur_in`) + câu hỏi nghiêng `rotationDeg: -2.4` (`word_stagger`) | Chạm nỗi đau bằng 3-4 nhịp cắt nhanh rồi đặt câu hỏi mở. |
| **2. Giới thiệu app (3s)** | `kind: "device"`, `viewport: { centerX: 0.5, centerY: 0.585, heightRatio: 0.61 }`, `blurKeyframes` (`14 -> 0`), `logo` + `glow` | Đưa sản phẩm vào trung tâm cân đối (lề đáy ~`11%`) bằng cú bật `ease_out_back`. |
| **3. Macro nghệ thuật 3D (2.8s)** | `kind: "device"`, `motion.preset: "low_angle_pitch_reveal"` hoặc `"diagonal_macro_glide"`, `transitionIn: { type: "cut" }`, `glassReflectionIntensity: 1.2-1.5` | Khoe chiều sâu 3D, cạnh titan và vệt phản xạ kính studio thật (không zoom phẳng 2D hay dán hộp chữ che màn hình). |
| **4. Phân tích / DOF (3s)** | `kind: "device"` làm mờ hậu cảnh (`blurKeyframes: 4 -> 16`) + `donut_chart` tâm màn hình + 3-4 thẻ `callout` rack-focus | Biến dữ liệu ứng dụng thành trực quan dễ nhớ. |
| **5. Thông báo chủ động (3s)** | `kind: "device"` + `callout` banner rộng (`minWidthRatio: 0.88`, `metaRightText: "now"`, `keyframes` thả từ trên xuống) | Nhấn mạnh tính năng nhắc nhở / cảnh báo tức thì. |
| **6. Thẻ số liệu lật màu (3s)** | 2-3 cảnh `kind: "graphic"` (`backgroundOrbs: []`), đổi màu nền liên hoàn + `counter` `220-340px` kèm `staggerSec: 0.14` | Đóng đinh 3 con số ấn tượng nhất theo nhịp trống. |
| **7. Đội hình 3 máy (2.5s)** | `shot.devices[]` gồm 3 máy (`zIndex: 0, 0, 1`, `centerX: 0.25 / 0.50 / 0.75`), làm mờ cuối cảnh (`blurKeyframes`) | Phô diễn độ phong phú (Light + Dark mode, nhiều màn hình). |
| **8. Endcard thương hiệu (3-4s)** | `kind: "graphic"`, `logo` spin-pop + `glow`, tên app `char_blur_in`, mô tả ngắn, `cta_pill` | Chốt thương hiệu sạch và kêu gọi tải ứng dụng. |
