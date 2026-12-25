# Lý Thuyết Ánh Sáng 3 Điểm, Thân Máy Đen & Phản Xạ Kính (`lighting`)

## 1. 6 Mẫu Ánh Sáng Hiệu Chuẩn Sẵn

| Preset (`lighting.preset`) | Bối cảnh phù hợp | Đặc điểm chính |
| :--- | :--- | :--- |
| `studio_bright` | Nền sáng trắng, bạch kim, xanh băng kiểu keynote | HDRI sáng cân bằng, tách sắc nét thân máy Black Titanium và bóng đổ 3D. |
| `soft_editorial` | Nền cát ấm, kem đá, sản phẩm thời trang và đời sống | Độ tương phản dịu, chuyển bóng bề mặt mượt, không gắt. |
| `dramatic_rim` | Nền tối có quầng sáng hậu cảnh (`radial_gradient` sáng sau lưng máy) | Đánh rim cạnh titan sắc nét kết hợp quầng đèn nền, giữ thân máy đen sâu. |
| `studio_dark` | Nền xám đậm trung tính có ánh sáng hậu cảnh vừa phải | Đèn chính dịu phía trước, đèn viền nhẹ, bảo toàn độ đen sâu OLED. |
| `warm_golden` | Đời sống, ẩm thực, du lịch, wellness tông ấm | Đèn chính và đèn viền tông ấm vàng kết hợp fill mát nhẹ. |
| `dual_color_accent` | Chiến dịch GenZ, game, công nghệ năng động | Hai đèn rim xanh lam và hồng cánh sen đối xứng hai bên cạnh máy. |

## 2. Tách Đèn Thân Máy Đen Và Vệt Phản Xạ Kính (Low-Key Dark Studio)

Để thân máy **Black Titanium** giữ nguyên độ đen sang trọng (không bị cháy bạc thành màu trắng) mà mặt kính màn hình vẫn có vệt sáng studio lướt qua đẹp mắt, **tách riêng hai tầng điều khiển**:

1. **Tầng Bước 1 (Đèn thân máy giữ dịu):**
   - Đặt `lighting.envIntensity: 0.40-0.50` (không đẩy lên `> 1.0` trên nền tối).
   - Đặt `key` dịu (`intensity: 1.5-1.9`, `elevationDeg: 44-56`), `fill` nhỏ (`0.25-0.40`), và một đèn `rim` mảnh dọc cạnh sườn trái (`azimuthDeg: -98` đến `-104`, `elevationDeg: 14-16`, `intensity: 2.6-3.2`).
   - Vật liệu Dynamic Island và viền kính mặt trước đã hiệu chuẩn thành khối đen bóng liền mạch, không bị lộ sáng xám.
2. **Tầng Bước 2 (Vệt sáng kính độc lập `glassReflectionIntensity: 0..3.0`):**
   - `glassReflectionIntensity` chỉ tác động lên lớp kính màn hình `SCREEN_0` ở Bước 2, hoàn toàn không làm sáng thân máy.
   - Cảnh đứng thẳng trên nền sáng (`studio_bright`): giữ `0.02-0.06` để màn hình UI sạch tuyệt đối.
   - Cảnh 3/4 nền tối (`hero_three_quarter`): đặt `0.16-0.26`.
   - Cảnh ngả sâu / cận cảnh chéo (`low_angle_pitch_reveal`, `diagonal_macro_glide`): đặt `0.15-0.45` khi dùng preset `dramatic_rim` mặc định (`envIntensity` cao), hoặc `1.2-1.55` chỉ khi chủ động hạ `lighting.envIntensity` xuống `0.40-0.50` kèm đèn `key` ở `azimuthDeg: -10, elevationDeg: 55` để tạo vệt phản xạ softbox trắng mịn tự quét qua mặt kính mà không làm mờ giao diện tối.

## 3. Chỉnh Tinh Theo Tọa Độ Cầu (`lighting.lights[]`)

Mỗi đèn nhận vai trò `role` (`key`, `fill`, `rim`), loại `kind` (`spot`, `directional`, `point`) và hướng chiếu quanh tâm máy:

- `azimuthDeg`: góc ngang từ `-180` đến `180` độ (`0` là chính diện camera, `+90` là bên phải, `-90` là bên trái, `180` là sau lưng).
- `elevationDeg`: góc ngẩng từ `-90` đến `90` độ (`0` là ngang tầm máy, `+90` là đỉnh đầu).
- `distance`: khoảng cách theo mét từ tâm máy (khuyên dùng `0.36-0.50` cho `spot`).

## 4. Ba Quy Tắc Tránh Lỗi Ánh Sáng

1. **Tách máy đen khỏi nền tối:** Đèn rim một mình không cứu được nền đen đặc (`luminance < 0.03`). Với nền tối, đặt quầng `radial_gradient` ngay sau lưng máy đạt độ sáng `>= 0.04` (hoặc phía trên đầu máy `centerY: 0.24` cho `low_angle_pitch_reveal`) đi kèm `dramatic_rim`.
2. **Không đẩy `key` > `3.0` để ép sáng kính:** Tăng đèn Bước 1 quá mạnh sẽ làm cháy bạc cạnh máy đen; thay vào đó giữ `key <= 2.0` và nâng `glassReflectionIntensity` ở Bước 2.
3. **Giữ `exposure` ổn định:** Đặt `exposure` quanh `0.95-1.08` và `toneMapping: "aces"`.
