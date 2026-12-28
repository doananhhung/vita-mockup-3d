# Kể Chuyện, Phân Tích Ứng Dụng & Chống Trùng Lặp Hiệu Ứng (`storytelling-and-copy`, `v5.1.0`)

Tài liệu này giúp lên kịch bản quảng cáo giàu nhịp điệu từ dữ liệu UI thật thay vì ghép khuôn tĩnh hay điểm danh từng tab.

## 1. Bóc Tách Video Ứng Dụng Trước Khi Viết Kịch Bản

Không đoán nội dung hay chọn ngẫu nhiên mốc cắt trong clip quay màn hình. Luôn chạy `inspect` cho từng tệp đầu vào và phân tích sâu clip ứng dụng:

```bash
npx vita-mockup-3d inspect ./logo.png
npx vita-mockup-3d analyze-app ./recording.mp4 --deep --heatmap ./ui-heatmap.png
```

Đầu ra cung cấp trực tiếp 4 nhóm dữ kiện:

1. **Mốc thời gian sạch (`cleanEndSec` và `segments[]`):** Tự tách phần cuối có rác Control Center hoặc thanh hệ thống để mọi `screenSegment` nằm gọn trong vùng sạch.
2. **Sự kiện & vùng nóng UI (`hotspotUvRect`):** Phân loại `tap_control`, `modal_popup`, `scroll_feed`, `screen_transition` và `os_chrome_artifact` để neo `focusRect`, `lens_magnifier`, `callout_pointer`, `pulse_beacon`, `route_trace` và `ui_popout`.
3. **Bảng màu đề xuất (`recommendedPalette`):** Tách màu nền chủ đạo (`dominantRgb`), màu nhấn (`accentPalette`) và theme gợi ý. Với ứng dụng độc lập, dùng màu từ `recommendedPalette` thay vì pha màu thương hiệu khác.
4. **Vệ sinh ảnh logo (`likelyOpaqueCard` / `recommendedLogoAction`):** Phát hiện logo bị dính nền đặc (`strip_solid_bg_or_match_bg`) trước khi ghép lên cảnh footage hoặc nền màu.

## 2. Cấu Trúc 5 Nhịp Thuần Nguyên Thủy & Kịch Bản Lai

Khi người dùng đưa `[clip UI + ảnh sản phẩm thật + logo]`, áp dụng giao thức Cinema-First của `v5.1.0` (không đặt trần credit): 2 đến 4+ clip `generate_video` thật (dựng lại ảnh ngang/thấp sang `9:16` bằng `generate_image` trước), 1 voiceover liền mạch (`analyze-voice` / `align-voice --text --audio`), 1 BGM và phần lõi 3D bám sát hotspot UI (đảo nhịp `hero_large` + `tactile_card` `ui_popout` + `followPopoutId` `tap_ripple` và `top_bleed_macro` + `bottom_safe`).

Sáng tạo tự do qua 6 hướng kể chuyện (*Sensory Arrival*, *Friction-to-Relief*, *POV Passenger Ride*, *Metric Proof Escalation*, *Visual Metaphor Match-Cut*, *Editorial Brand Film*) và cờ `--narrative-arc` (`hook_demo_proof`, `pov_journey`, `problem_relief`, `editorial_montage`, `feature_escalation`, `auto`) thay vì lặp 1 công thức.

Với ảnh tham chiếu thật, luôn giữ nguyên tính xác thực thương hiệu (ví dụ xe Green SM là xe VinFast nên giữ nguyên logo VinFast và vô lăng thật) bằng `firstFrame` + `role: "subject to preserve"` khi sinh Diffusion và kiểm tra lại khung hình; không bỏ qua Diffusion. Các chi tiết thẩm mỹ tùy chọn như biển số nước ngoài hay watermark góc được giữ nguyên trong video kèm gợi ý tùy chọn sau giao hàng (**post-delivery optional suggestion**).

| Nhịp | Vai trò kể chuyện | Loại cảnh & Góc máy gợi ý | Ghi chú chữ & thời gian |
| :--- | :--- | :--- | :--- |
| 1. Hook nỗi đau | Nêu câu hỏi hoặc tình huống mở đầu | `kind: "footage"` (match-cut) hoặc `kind: "graphic"` (`word_stagger`, `backgroundOrbs[]`) | Chữ không khung kèm `textShadow: true` trên footage; dùng `localStartSec`/`localEndSec` |
| 2. Hero "Aha" | Giới thiệu giải pháp trung tâm | `kind: "device"` toàn cảnh (`whip_orbit_reveal` hoặc `hero_three_quarter`, `blurKeyframes: 14 -> 0`) | 1 tiêu đề lợi ích 3-6 từ |
| 3. Cận cảnh 3D | Khoe độ mượt UI và `hotspotUvRect` | `kind: "device"` (`dolly_hotspot_zoom` hoặc `diagonal_macro_glide`, `transitionIn: { type: "cut" }`) | Giữ sạch chữ để mắt tập trung vào UI và khối 3D |
| 4. Bằng chứng / Chiều sâu | Làm rõ 1 con số hoặc thao tác then chốt | `kind: "device"` làm mờ DOF kèm `odometer_roll` / `callout_pointer` / `lens_magnifier`, hoặc `devices[]` 2-3 máy | Số liệu phải khớp nguyên văn khung hình app |
| 5. Endcard CTA | Chốt giá trị cốt lõi và hành động | `kind: "graphic"` hoặc `kind: "device"` gọn (`char_blur_in` + `cta_pill`) | Trên nền sáng 3D đặt `shot.edgeScrims: []` nếu không cần scrim |

## 3. Khóa Nhịp Với Thời Lượng Chuyển Cảnh

- **`transitionTimingMode: "preserve_total"` vs `"overlap"`:** Mặc định `"overlap"` làm tổng thời lượng video ngắn lại bằng tổng phần chồng chuyển cảnh. Khi bám kịch bản voiceover, bật `"preserve_total"` để `outputDurationSec === sum(baseFrameCounts)/fps`.
- **`timelineSummary`:** Đọc mảng `shots[]` trong đầu ra của `validate` / `critique` để nắm chính xác `outputStartSec`, `outputEndSec` và `transitionOverlapSec` của từng cảnh.
- **Ưu tiên `localStartSec` / `localEndSec`:** Luôn neo thời gian overlay tương đối theo `shotId`. Nếu dùng `startSec` / `endSec` tuyệt đối tràn khỏi cảnh neo, `critique` sẽ báo lỗi `OVERLAY_OUTSIDE_SHOT_WINDOW`.

## 4. Nguyên Tắc Viết Chữ Quảng Cáo Tiếng Việt

Viết ngắn để đọc kịp trong 1.5 giây, chuyển từ mô tả tính năng sang lợi ích nhìn thấy ngay:

| Tránh (liệt kê tính năng / sáo rỗng) | Nên dùng (giá trị / hình ảnh cụ thể) |
| :--- | :--- |
| "Chấm điểm mỗi sáng" / "Theo dõi chỉ số" | "Biết rõ đêm qua bạn hồi phục bao nhiêu" |
| "Tính năng X, Y, Z trong tầm tay" | Chọn đúng 1 chỉ số nổi bật nhất trên màn hình |
| "Trải nghiệm đỉnh cao / mượt mà" | "Đặt xong trong 3 giây" |
| "Một chạm cho mọi hóa đơn" | "Hóa đơn đến hạn, app tự nhắc trước 2 ngày" |

Quy tắc biên tập: mỗi `headline` giữ 3-6 từ, tối đa 2 dòng; không lặp khuôn câu; mọi con số đều phải đối chiếu trực tiếp từ clip nguồn.

## 5. Ma Trận Chống Trùng Lặp Hiệu Ứng & Lỗi Mới (`v4.0.0`)

`critiqueScene` kiểm tra cả lỗi cấu trúc lẫn nhịp điện ảnh:

1. **Lỗi neo sai cảnh (`OVERLAY_OUTSIDE_SHOT_WINDOW`, `error`):** Overlay có `startSec`/`endSec` tuyệt đối nằm ngoài cửa sổ cảnh neo (`+/- 0.05s`). Chuyển sang `localStartSec`/`localEndSec`.
2. **Không lặp góc máy kề nhau (`REPETITIVE_MOTION_PRESET`):** Hai cảnh `device` liên tiếp dùng `motion.preset` khác nhau, không preset nào vượt `60%` tổng số cảnh `device`.
3. **Không xếp slide đứng thẳng giống nhau (`MONOTONOUS_SHOT_LAYOUT`):** Tránh `>= 3` cảnh `device` liên tiếp cùng bố cục đứng thẳng và vị trí chữ giống nhau.
4. **Bắt buộc tương phản cỡ cảnh (`MISSING_VISUAL_VARIETY`):** Video `>= 4` cảnh `device` và `>= 10s` cần ít nhất 1 cảnh cận/macro, DOF `blurKeyframes > 4`, hoặc `devices.length >= 2`.
5. **Chừa nhịp thở hình ảnh (`TEXT_ON_EVERY_SHOT`):** Video từ 5 cảnh trở lên phải có ít nhất 1 cảnh `device` sạch chữ.
6. **Đổi nhịp xuất hiện chữ (`REPETITIVE_OVERLAY_ANIMATION`):** Khi có `>= 4` `headline`, phối hợp tối thiểu 2 kiểu `enterAnimation`.

## 6. Khởi Tạo Nhanh Bằng `compose-from-app` (`resolveAdaptiveStoryAxes`)

Thay vì dùng khuôn mẫu cố định, dựng scene đa trục trực tiếp từ dữ liệu UI thật:

```bash
npx vita-mockup-3d compose-from-app <clip.mp4> --style <style> --camera-pack <camera> --text-pack <text> --fx-pack <fx> --aspect 9:16 --out scene.v1.json
```

Bỏ trống cả 4 cờ trục để `resolveAdaptiveStoryAxes` tự chọn bộ trục phù hợp với bảng màu, độ sáng và mật độ chuyển động của clip.
