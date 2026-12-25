# Kể Chuyện, Phân Tích Ứng Dụng & Chống Trùng Lặp Hiệu Ứng (`storytelling-and-copy`)

Tài liệu này giúp lên kịch bản quảng cáo giàu nhịp điệu cho mọi loại ứng dụng (tài chính, sức khỏe, học tập, năng suất, thương mại) thay vì liệt kê từng tab UI như bài trình chiếu slide.

## 1. Bóc Tách Video Ứng Dụng Trước Khi Viết Kịch Bản

Không đoán nội dung hay chọn ngẫu nhiên mốc cắt trong clip màn hình. Luôn chạy lệnh sau trước khi tạo `scene.v1.json`:

```bash
npx vita-mockup-3d analyze-app ./recording.mp4 --out ./app-map.png
```

Đầu ra cung cấp 3 dữ kiện trực tiếp cho kịch bản:

1. **Mốc thời gian từng màn hình (`segments[]`):** `startSec`, `endSec`, `avgLuminance` và `mood` (`dark` / `mid` / `light`).
2. **Khoảnh khắc đắt giá nhất (`heroSegmentIndex` / `activityScore`):** Đoạn có mật độ chuyển động UI và tương tác cao nhất, được gắn nhãn `suggestedRole: "macro_highlight"`. Đưa đoạn này vào cảnh cận 3D (`diagonal_macro_glide` hoặc `low_angle_pitch_reveal`).
3. **Bảng màu đề xuất (`recommendedPalette`):** Tự tách màu nền chủ đạo (`dominantRgb`), 2 đến 4 màu nhấn đặc trưng của UI (`accentPalette`) và theme khởi đầu (`midnight_dark` / `apple_light` / `fintech_ice`). Khi quảng cáo ứng dụng độc lập, lấy màu từ `recommendedPalette` thay vì trộn màu thương hiệu khác.

## 2. Cấu Trúc 5 Nhịp Chống "Điểm Danh Tab UI"

Một video quảng cáo ngắn (`12-22s`) không nên đi lần lượt từng tab màn hình từ đầu đến cuối rồi mô tả lại nguyên văn nội dung trên ảnh. Chỉ chọn **2 đến 3 điểm khác biệt rõ nhất** và sắp theo 5 nhịp:

| Nhịp | Vai trò kể chuyện | Loại cảnh & Góc máy gợi ý | Ghi chú chữ |
| :--- | :--- | :--- | :--- |
| 1. Hook nỗi đau | Nêu câu hỏi hoặc vấn đề người xem gặp ngay | `kind: "graphic"` (`word_stagger`, `backgroundOrbs[]`) | 1 câu ngắn 4-7 từ, tô màu nhấn `*...*` đúng từ khóa |
| 2. Hero "Aha" | Giới thiệu giải pháp trung tâm của app | `kind: "device"` toàn cảnh (`rise_in` hoặc `hero_three_quarter`, `blurKeyframes: 14 -> 0`) | 1 tiêu đề lợi ích 3-6 từ |
| 3. Cận cảnh 3D | Khoe độ mượt UI và khoảnh khắc `macro_highlight` | `kind: "device"` (`diagonal_macro_glide` hoặc `low_angle_pitch_reveal`, `transitionIn: { type: "cut" }`) | **Giữ sạch chữ** để người xem tập trung vào giao diện và khối 3D |
| 4. Bằng chứng / Chiều sâu | Làm rõ 1 con số hoặc cơ chế đáng nhớ | `kind: "device"` làm mờ DOF (`blurKeyframes: 4 -> 16`) kèm `donut_chart`/`callout`, hoặc `kind: "graphic"` số liệu (`counter`), hoặc `devices[]` 2-3 máy | Số liệu phải lấy nguyên văn từ màn hình app, không tự bịa |
| 5. Endcard CTA | Chốt giá trị cốt lõi và hành động | `kind: "graphic"` hoặc `kind: "device"` gọn (`hero_outro`, `char_blur_in` + `cta_pill` bo tròn `pill`) | Bỏ logo/tên nếu clip nguồn không có tên app |

## 3. Nguyên Tắc Viết Chữ Quảng Cáo Tiếng Việt

Viết ngắn để người xem đọc kịp trong 1.5 giây thay vì dịch lại tên menu. Chuyển hóa từ *tính năng* sang *kết quả người dùng cảm nhận*:

| Tránh (mô tả tính năng / sáo rỗng) | Nên dùng (nói thẳng giá trị / hình ảnh cụ thể) |
| :--- | :--- |
| "Chấm điểm mỗi sáng" / "Theo dõi chỉ số" | "Biết rõ đêm qua bạn hồi phục bao nhiêu" |
| "Tính năng X, Y, Z trong tầm tay" | Tách thành 1 ý sắc: chọn đúng 1 chỉ số nổi bật nhất |
| "Trải nghiệm đỉnh cao / mượt mà" | Mô tả hành động thật: "Đặt xong trong 3 giây" |
| "Một chạm cho mọi hóa đơn" | "Hóa đơn đến hạn, app tự nhắc trước 2 ngày" |
| "Giao diện tối giản hiện đại" | Để khung hình 3D tự chứng minh, không viết câu tự khen |

Quy tắc biên tập nhanh:
- Mỗi `headline` giữ 3 đến 6 từ, tối đa 2 dòng; không nhét danh sách có dấu phẩy dài.
- Không lặp cùng 1 từ nhấn hay 1 khuôn câu (ví dụ liên tiếp mở đầu bằng động từ liệt kê).
- Mọi con số (`+18%`, `92 điểm`, `2.4 giây`) bắt buộc đối chiếu đúng với khung hình thật trong clip nguồn.

## 4. Ma Trận Chống Trùng Lặp Hiệu Ứng & Bố Cục

Bộ kiểm tra `critiqueScene` sẽ phát cảnh báo (`warning`) nếu vi phạm nhịp điện ảnh:

1. **Không lặp góc máy kề nhau (`REPETITIVE_MOTION_PRESET`):** Hai cảnh `device` liên tiếp phải dùng `motion.preset` khác nhau, và không dùng 1 preset cho quá `60%` tổng số cảnh `device`.
2. **Không xếp slide đứng thẳng giống hệt nhau (`MONOTONOUS_SHOT_LAYOUT`):** Tránh đặt `>= 3` cảnh `device` liên tiếp cùng 1 máy đứng thẳng `viewport` giống nhau kèm chữ ở cùng 1 `slot`. Xen kẽ ít nhất 1 cảnh `graphic`, `low_angle_pitch_reveal`, `diagonal_macro_glide`, DOF `blurKeyframes`, hoặc `devices[]` 2-3 máy.
3. **Bắt buộc có tương phản cỡ cảnh (`MISSING_VISUAL_VARIETY`):** Video `>= 4` cảnh `device` và `>= 10s` phải có ít nhất 1 cảnh cận cảnh 3D (`low_angle_pitch_reveal` / `diagonal_macro_glide` / `focus_zoom` / `keyframes`), hoặc DOF `blurKeyframes > 4`, hoặc cảnh đa thiết bị (`devices.length >= 2`).
4. **Chừa nhịp thở hình ảnh (`TEXT_ON_EVERY_SHOT`):** Video từ 5 cảnh trở lên phải có ít nhất 1 cảnh `device` sạch chữ (thường là cảnh macro/cận chéo 3D).
5. **Đổi nhịp xuất hiện chữ (`REPETITIVE_OVERLAY_ANIMATION`):** Khi có `>= 4` `headline`, phối hợp tối thiểu 2 kiểu `enterAnimation` theo vai trò (`word_stagger` cho hook, `blur_in` cho hero, `fade_up` cho ý bổ trợ, `char_blur_in` cho endcard).

## 5. Điểm Khởi Đầu Nhanh Bằng `compose`

Thay vì sao chép mẫu 3 hồi cũ lặp `bottom_peek`, tạo bộ khung đa hồi đã vượt qua `0` lỗi và `0` cảnh báo rồi thay `screenSegment` theo kết quả `analyze-app`:

```bash
npx vita-mockup-3d compose --theme <midnight_dark\|apple_light\|fintech_ice> --blueprint launch_multi_act --aspect 9:16 --out scene.v1.json
```

Với video ngắn khoảng 10 đến 14 giây tập trung 1 tính năng chủ lực, dùng `--blueprint feature_macro_dof`.
