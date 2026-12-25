# Typography Kinetic, Thẻ Nổi & Vùng An Toàn (`typography`)

## 4 Bộ Preset Chữ Hiệu Chuẩn (`typographyPreset`)

| Preset | Phong cách & Font mặc định | Nút CTA & Căn lề mặc định |
| :--- | :--- | :--- |
| `editorial_clean` | Sans hiện đại (`Be Vietnam Pro`), display `78px` weight `600`, tracking `-0.028em`, leading `1.08` | Nút vuông phẳng (`square`); tự căn giữa trên khung 9:16, căn trái trên khung ngang |
| `minimal_keynote` | Display tinh gọn (`Be Vietnam Pro`), `82px` weight `600`, tracking `-0.03em` | Nút viên thuốc phẳng (`pill`); luôn căn giữa |
| `editorial_serif` | Serif báo chí (`Playfair Display` nếu máy có cài, không thì `Be Vietnam Pro`, `84px` weight `500`) + Sans thân | Nút vuông phẳng; tự căn giữa trên khung 9:16, căn trái trên khung ngang |
| `bold_campaign` | Display lớn mạnh (`88px` weight `700`, tracking `-0.032em`, leading `1.04`) | Nút viên thuốc phẳng; tự căn giữa trên khung 9:16, căn trái trên khung ngang |

## Tính Năng Kinetic & Nguyên Tử 2D (`v2.1` & `v2.2`)

1. **Nhấn màu từng từ ngay trong câu (`*...*`):** Đặt từ khóa trong cặp dấu sao, ví dụ `"Mọi chi tiêu\n*rõ từng đồng.*"` để tô màu `accentRgb` đúng cụm từ khóa trong khi phần còn lại giữ màu `colorRgb` (dùng `\*` nếu cần dấu sao nguyên văn).
2. **Hoạt ảnh chữ nâng cao:** Ngoài `fade_up`, `slide_in`, `scale_pop`, `mask_reveal`, dùng `blur_in` (mở nét từ mờ sang rõ kiểu Apple), `word_stagger` (hiện từng từ lần lượt theo nhịp), `char_blur_in` (lộ từng ký tự từ trái sang phải có mờ chuyển động), và `spring_pop` (nảy đàn hồi cho nút CTA và thẻ nổi).
3. **Keyframes 2D tổ hợp (`keyframes[]`), xoay (`rotationDeg`), hào quang (`glow`) & thứ tự lớp (`zIndex`):** Mọi overlay đều hỗ trợ xoay góc (`-180` đến `180` độ), hào quang mềm (`glow: { colorRgb, opacity, radiusPx }`), sắp thứ tự lớp (`zIndex`), và mảng `keyframes` 2D cho `offsetXPx`, `offsetYPx`, `scale`, `rotationDeg`, `opacity`, `blurPx` (phục vụ rack-focus blur, icon xoay-nảy, quỹ đạo cong).
4. **Bộ đếm số động (`kind: "counter"`):** Đặt ở `slot: "center"` hoặc `anchor` với `{ from, to, decimals, prefix, suffix, unit, caption, locale, countDurationSec, staggerSec }`. Hỗ trợ `fontSizePx` lên tới `420` cho số liệu toàn màn hình (ví dụ `6.5` ở `340px`, `$0.20` ở `270px`, `10,674` ở `224px`), đồng thời tự giữ trần cân đối cho `unit` (`<= 92px`) và `caption` (`<= 50px`). Dùng `staggerSec: 0.14` để dòng đơn vị và chú thích xuất hiện trễ nhịp sau con số chính.
5. **Biểu đồ vòng vector động (`kind: "donut_chart"`):** Khai báo `donut: { sizePx, thicknessRatio, startAngleDeg, sweepDurationSec, gapDeg, centerFillRgb, slices, centerCounter }` để tự quét góc `0 -> 360` độ song song số đếm ở tâm, không cần ghép ảnh PNG tĩnh.
6. **Thẻ UI nổi bật (`kind: "callout"`):** Vẽ thẻ thông báo kiểu iOS (`text`, `callout: { badgeText, metaRightText, subtitle, iconPath, cardFillRgb, radiusPx, minWidthRatio }`) hoặc ảnh PNG (`imagePath`) tại tọa độ tự do `anchor: { xRatio, yRatio }` kèm bóng đổ nổi `elevationShadow: true`. Với thẻ thông báo ngang như iOS banner, đặt `minWidthRatio: 0.86-0.90` và `metaRightText: "now"` để thẻ trải rộng đúng chuẩn di động và ghim nhãn giờ sát mép phải.

## Cỡ Chữ Khuyến Nghị Cho Video Dọc `1080x1920` (Phong Cách Apple Launch)

| Vai trò chữ | Cỡ chữ (`fontSizePx`) | Tracking & Leading | Ghi chú tương phản |
| :--- | :--- | :--- | :--- |
| Hook 1-2 từ (`Fuel.`, `Nhanh.`) | `160-196` (`weight: 800`) | `-0.04em`, `0.98` | Màu mực sâu `[10, 12, 16]` trên nền sáng sạch |
| Tiêu đề cảnh (`Every car.`) | `128-152` (`weight: 800`) | `-0.04em`, `0.98-1.02` (thường) hoặc `1.22-1.28` (tiếng Việt IN HOA, mặc định tự chọn) | Màu nhấn trên nền sáng pastel cần đủ đậm để đạt `>= 4.5:1` (ví dụ xanh lá `[10, 126, 56]`); khi đặt `uppercase: true` trên tiếng Việt nhiều dòng bắt buộc giữ `lineHeight >= 1.2` để dấu kép (`Ắ`, `Ầ`, `Ủ`) không chạm dòng trên |
| Phụ đề / Giá tiền | `48-74` (`weight: 500-700`) | `-0.02em`, `1.15` | Luôn kiểm tra WCAG `>= 4.5:1` trước khi render |
| Số thống kê (`counter`) | `220-340` (`weight: 800`) | `-0.04em` | 1-3 ký tự dùng `300-340px`; 5-6 ký tự dùng `210-240px` |
| Thẻ `callout` & Nút `cta_pill` | `32-38` (card) / `40-46` (CTA) | `-0.01em` | `cta_pill` tự dùng đệm rộng (`padX: 56`, `padY: 30`) |

## Luật Căn Trục & Chống Mùi "AI Slop"

1. **Khóa chung một trục trung tâm trên khung dọc 9:16:** Trên video dọc, `top_safe`, `bottom_safe` và `center` mặc định căn giữa (`50%`). Với logo PNG, cắt sát viền ảnh (không thừa khoảng trong suốt một bên) để tâm thị giác trùng chính xác trục khung hình.
2. **Không chèn chữ vào mọi cảnh:** Giữ sạch chữ trên cảnh zoom macro cận cảnh để người xem tập trung vào giao diện và viền máy.
3. **Không đổ bóng đen nhòe mặc định trên chữ:** Giữ `textShadow: false`; chỉ dùng `elevationShadow: true` cho thẻ nổi `callout` hoặc nút cần tách độ sâu.
4. **Ngắn và cân 2 dòng:** Mỗi `headline` tối đa `8` từ và tối đa `2` dòng; tốc độ đọc giữ dưới `4` từ mỗi giây.

## Vùng An Toàn (`safeZone`) & Phông Tiếng Việt

- **Bố cục cân đối toàn khung (`safeZone: "none"`, mặc định):** Chừa lề trên `8%`, lề dưới `9%`, lề hai bên `8%`.
- **Quảng cáo mạng xã hội có nút che:** Khai báo `"safeZone": "tiktok"` (hoặc `"reels"`, `"shorts"`) để `top_safe`/`bottom_safe` tự né vùng caption và cột nút.
- **Phông mặc định `Be Vietnam Pro` đi kèm gói** (400, 600, 700, 800), không cần cài. Phông khác: đặt `fontPath`. `critique` cảnh báo khi phông không có trên máy hoặc thiếu ký tự.
- **Phông tiếng Việt có sẵn trong Vita Dream Sandbox:** `Be Vietnam Pro`, `Inter`, `Playfair Display`, `Noto Sans`, `Noto Serif`, `Roboto`. Tránh `Georgia` vì thiếu dấu tiếng Việt tổ hợp (`ầ`).
- **Tương phản WCAG 2.1:** Tối thiểu `4.5:1` cho chữ thường, dòng phụ, chữ trong thẻ `callout` và nút CTA; tối thiểu `3.0:1` cho `headline` cỡ lớn (`>= 48px`).
