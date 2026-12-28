# Typography Kinetic, Scrim Theo Cảnh & Vùng An Toàn (`typography`, `v4.0.0`)

## 4 Bộ Preset Chữ Hiệu Chuẩn (`typographyPreset`)

| Preset | Phong cách & Font mặc định | Nút CTA & Căn lề mặc định |
| :--- | :--- | :--- |
| `editorial_clean` | Sans hiện đại (`Be Vietnam Pro`), display `78px` weight `600`, tracking `-0.028em`, leading `1.08` | Nút vuông phẳng (`square`); căn giữa trên 9:16, căn trái trên khung ngang |
| `minimal_keynote` | Display tinh gọn (`Be Vietnam Pro` + `Inter`), `82px` weight `600`, tracking `-0.03em` | Nút viên thuốc phẳng (`pill`); luôn căn giữa |
| `editorial_serif` | Serif báo chí (`Playfair Display` / `Cambria`, `84px` weight `500`) + Sans thân | Nút vuông phẳng; căn giữa trên 9:16, căn trái trên khung ngang |
| `bold_campaign` | Display lớn mạnh (`88px` weight `700`, tracking `-0.032em`, leading `1.04`) | Nút viên thuốc phẳng; căn giữa trên 9:16, căn trái trên khung ngang |

## Tính Năng Kinetic & Cải Tiến `v4.0.0`

1. **Nhấn màu từng từ (`*...*`):** Đặt từ khóa trong cặp dấu sao, ví dụ `"Mọi chi tiêu\n*rõ từng đồng.*"` để tô `accentRgb` đúng cụm từ khóa (`\*` nếu cần dấu sao nguyên văn).
2. **`highlightSweep.direction`:** Dải bút dạ quang hỗ trợ `"left_to_right"` (mặc định) và `"right_to_left"`. Cắt clip trùng khít biên dải sáng để chữ bên trong tự đảo tương phản WCAG so với chữ nền chưa quét, không cắt dấu tiếng Việt kép (`Ấ`, `Ế`, `Ố`, `Ứ`).
3. **Bộ đếm `odometer` (`digitHeightFactor`, `staggerPerDigit`):** Trong `kind: "counter"` kiểu `odometer_roll`, chỉnh `digitHeightFactor` (`0.8` đến `2.0`) để thay đổi chiều cao ô cuộn và `staggerPerDigit` (`0` đến `0.5`) để lệch nhịp bắt đầu từng cột số; tại `progress = 1.0` mọi cột đáp đúng giá trị đích. Hỗ trợ `fontSizePx <= 420` và `staggerSec`.
4. **Cửa sổ thời gian theo cảnh (`localStartSec` / `localEndSec`):** Khi overlay có `shotId`, dùng `localStartSec` / `localEndSec` tương đối theo cảnh đó thay vì `startSec` / `endSec` tuyệt đối để tránh lệch nhịp khi đổi thời lượng cảnh trước hoặc bật `transitionTimingMode: "preserve_total"`. Nếu đặt thời gian tuyệt đối tràn khỏi cảnh neo, `critique` báo lỗi `OVERLAY_OUTSIDE_SHOT_WINDOW`.
5. **Keyframes 2D, biểu đồ & thẻ nổi:** Hỗ trợ `keyframes[]`, `rotationDeg`, `glow`, `zIndex`, `donut_chart`, `callout` (thẻ iOS với `minWidthRatio: 0.86-0.90`, `metaRightText: "now"`), `callout_pointer` neo theo `targetUv`, và `split_curtain`.

## Tương Phản Theo Từng Cảnh (`shot.edgeScrims`) & Chữ Không Khung

- **Trên cảnh `kind: "footage"`:** Ưu tiên chữ không khung (frameless typography) kèm `textShadow: true` hoặc `shot.edgeScrims` phủ đúng mép chữ (`opacity >= 0.55`). Không đặt hộp `backdrop` tối ở giữa màn hình che mất ảnh hoặc video sản phẩm. Nếu thiếu cả `edgeScrim` (`>= 0.25`), `backdrop` (`>= 0.35`) lẫn `textShadow: true`, `critique` sẽ báo cảnh báo `FOOTAGE_TEXT_NO_CONTRAST_GUARD`.
- **Trên cảnh `kind: "device"` sáng:** Khai báo `shot.edgeScrims: []` để tắt hoàn toàn scrim kế thừa từ cấp scene. Chỉnh `shot.edgeScrims` chỉ làm mất cache Bước 3 (`step3_only`).
- **Kiểm tra nền logo trước khi đặt lên nền màu/footage:** Chạy `inspect <logo.png>` để đọc `likelyOpaqueCard`, `hasTransparentPixels`, `cornerRgb` và `recommendedLogoAction`. Nếu logo còn nền đặc hình chữ nhật đặt trên footage hoặc nền lệch màu (`distance > 35`), `critique` báo cảnh báo `OPAQUE_LOGO_ON_COLORED_BG`.

## Cỡ Chữ Khuyến Nghị Cho Video Dọc `1080x1920`

| Vai trò chữ | Cỡ chữ (`fontSizePx`) | Tracking & Leading | Ghi chú tương phản |
| :--- | :--- | :--- | :--- |
| Hook 1-2 từ | `160-196` (`weight: 800`) | `-0.04em`, `0.98` | Màu mực sâu `[10, 12, 16]` trên nền sáng sạch |
| Tiêu đề cảnh | `128-152` (`weight: 800`) | `-0.04em`, `0.98-1.02` hoặc `1.24-1.30` (IN HOA tiếng Việt) | Tiếng Việt IN HOA nhiều dòng tự nâng `lineHeight` lên `1.24` (`1.28` khi có dấu kép) |
| Phụ đề / Giá tiền | `48-74` (`weight: 500-700`) | `-0.02em`, `1.15` | Kiểm tra WCAG `>= 4.5:1` trước khi render |
| Số thống kê (`counter`) | `220-340` (`weight: 800`) | `-0.04em` | 1-3 ký tự dùng `300-340px`; 5-6 ký tự dùng `210-240px` |
| Thẻ `callout` & CTA | `32-38` (card) / `40-46` (CTA) | `-0.01em` | `cta_pill` tự dùng đệm rộng (`padX: 56`, `padY: 30`) |

## Vùng An Toàn (`safeZone`) & Phông Tiếng Việt

- **Mặc định (`safeZone: "none"`):** Chừa lề trên `8%`, dưới `9%`, hai bên `8%`.
- **Mạng xã hội:** Dùng `"tiktok"`, `"reels"` hoặc `"shorts"` để tự né vùng mô tả và nút tương tác.
- **Phông tiếng Việt có sẵn trong Sandbox:** `Be Vietnam Pro`, `Inter`, `Playfair Display`, `Noto Sans`, `Noto Serif`, `Roboto`. Tránh `Georgia` vì thiếu dấu tiếng Việt tổ hợp (`ầ`).
- **Tương phản WCAG 2.1:** Tối thiểu `4.5:1` cho chữ thường, dòng phụ, thẻ `callout` và nút CTA; tối thiểu `3.0:1` cho `headline` cỡ lớn (`>= 48px`).

## Xếp Chồng Quang Học, Bám Thiết Bị & Điểm Nhấn (`v5.2.0`)

- **Khoảng cách cặp quang học:** `layoutSlotStack` tự tính khoảng cách theo vai trò (`eyebrow` tới `headline`: `14px`, `badge` tới `headline`/`counter`: `22px`, `headline`/`counter` tới `subheadline`: `18px`, tới `cta_pill`: `34px`, `logo` tới khối chữ: `28px`, mặc định `20px` nhân tỷ lệ khung) và cắt bỏ phần đệm thừa ở dòng cuối. Không cộng dồn `offsetYPx` lớn khi đã dùng xếp chồng tự động.
- **Tự bám khung điện thoại trên video dọc:** Với khung dọc (`height > width * 1.1`) có dữ liệu `deviceBbox`, cụm `top_safe` tự bám sát mép trên thiết bị (khoảng cách mục tiêu `68px`, tối thiểu `36px`) và `bottom_safe` bám sát mép dưới thiết bị (mục tiêu `76px`, tối thiểu `36px`), vẫn bị kẹp trong `safeRect`.
- **Nhãn kính mờ, chữ chuyển sắc & viền `backdrop`:** Đặt `badgeStyle: "glass_pill"` trên `badge` để vẽ nền mờ `0.62` kèm viền sáng mảnh `1.5px`. Đặt `textGradient: { topRgb, bottomRgb }` để tạo chuyển sắc dọc trên chữ tiêu đề, văn bản hoặc số đếm. Có thể thêm `borderRgb`, `borderWidthPx` (`0..12`), `borderOpacity` (`0..1`) trực tiếp trên `backdrop`.
