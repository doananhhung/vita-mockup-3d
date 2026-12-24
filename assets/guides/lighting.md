# Lý Thuyết Ánh Sáng 3 Điểm & Bảo Vệ OLED (`lighting`)

## 6 Mẫu Ánh Sáng Hiệu Chuẩn Sẵn

| Preset (`lighting.preset`) | Bối cảnh phù hợp | Đặc điểm chính |
| :--- | :--- | :--- |
| `studio_bright` | Nền sáng trắng, bạch kim, xanh băng kiểu keynote (ưu tiên số 1 cho máy đen) | HDRI sáng cân bằng, tách sắc nét thân máy Black Titanium và bóng đổ 3D. |
| `soft_editorial` | Nền cát ấm, kem đá, sản phẩm thời trang và đời sống | Độ tương phản dịu, chuyển bóng bề mặt mượt, không gắt. |
| `dramatic_rim` | Nền tối có quầng sáng hậu cảnh (`radial_gradient` sáng sau lưng máy) | Tăng mạnh hai đèn rim ngược góc để bắt viền titan kết hợp quầng đèn nền. |
| `studio_dark` | Nền xám đậm trung tính có ánh sáng hậu cảnh vừa phải | Đèn chính dịu phía trước, đèn viền nhẹ, bảo toàn độ đen sâu OLED. |
| `warm_golden` | Đời sống, ẩm thực, du lịch, wellness tông ấm | Đèn chính và đèn viền tông ấm vàng kết hợp fill mát nhẹ. |
| `dual_color_accent` | Chiến dịch GenZ, game, công nghệ năng động | Hai đèn rim xanh lam và hồng cánh sen đối xứng hai bên cạnh máy. |

## Chỉnh Tinh Theo Tọa Độ Cầu (`lighting.lights[]`)

Mỗi đèn nhận vai trò `role` (`key`, `fill`, `rim`), loại `kind` (`spot`, `directional`, `point`) và hướng chiếu trực quan quanh tâm máy:

- `azimuthDeg`: góc ngang từ `-180` đến `180` độ (`0` là chính diện camera, `+90` là bên phải, `180` là sau lưng).
- `elevationDeg`: góc ngẩng từ `-90` đến `90` độ (`0` là ngang tầm máy, `+90` là đỉnh đầu).
- `distance`: khoảng cách theo mét từ tâm máy (khuyên dùng `0.36-0.50` cho `spot`).

## Ba Quy Tắc Tránh Lỗi Ánh Sáng

1. **Tách máy đen khỏi nền tối:** Đèn rim một mình không cứu được nền đen đặc (`luminance < 0.03`). Với nền tối, bắt buộc đặt quầng sáng nền ngay sau lưng máy đạt độ sáng `>= 0.04` (hoặc dùng nền sáng `>= 0.08`) và giữ tổng đèn `rim >= 0.30` khi độ sáng nền nằm trong `0.03-0.08`.
2. **Giữ nền đen OLED sạch:** Lõi render giữ sẵn ngưỡng cắt phản xạ `STUDIO_BLACK_FLOOR`. Với nền tối đặt `glassReflectionIntensity` khoảng `0.03-0.05`; với nền sáng (`studio_bright`, HDRI cường độ cao) giảm xuống `0.01-0.02` để kính vẫn có vệt sáng nhẹ mà màn hình OLED không bị phủ sương xám.
3. **Không quá sáng `exposure`:** Giữ `exposure` quanh `0.95-1.08` và `toneMapping: "aces"` cho cảnh quảng cáo chuẩn; tránh nâng `exposure > 1.3` làm cháy vệt sáng cạnh kim loại.
