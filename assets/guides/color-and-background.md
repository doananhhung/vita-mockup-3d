# Phối Màu & Dựng Nền Có Điểm Nhấn (`color-and-background`)

## Nguyên Tắc Tách Khối Cho Máy Black Titanium

Model mặc định là `iphone-18-pro-max` màu đỏ rượu; `iphone-15-pro-max` có thân màu **Black Titanium (đen titan)**. Đặt máy đen trên nền đen phẳng (`solid [11, 14, 20]`) sẽ làm toàn bộ viền máy chìm vào nền và triệt tiêu bóng đổ 3D.

1. **Ưu tiên nền sáng studio có chiều sâu ánh sáng:** Với tài chính, năng suất và đời sống, chọn nền sáng sạch kiểu phông vô cực (`radial_gradient` từ tâm sáng `[244, 248, 255]` ra viền `[204, 217, 236]` hoặc tông cát ấm `[250, 244, 234]` ra `[224, 212, 196]`). Thân máy đen và bóng đổ 3D sẽ bật khối tự nhiên nhất.
2. **Nền tối bắt buộc phải có quầng sáng hậu cảnh (backdrop halo):** Khi thương hiệu dùng dark-mode, đặt tâm `radial_gradient` sáng rõ ngay sau thân máy (`innerRgb` có độ sáng `>= 0.04`, ví dụ `[64, 88, 130]` tỏa ra `[14, 19, 30]`) với `centerY: 0.62` cho `bottom_peek` và `centerY: 0.38` cho `top_heavy`, đi kèm `dramatic_rim`.
3. **Đổi nhịp ánh sáng nền theo từng hồi:** Chuyển sắc độ hoặc cấu trúc nền giữa Hook và Demo (ví dụ từ `radial_gradient` sang `mesh_gradient` cùng họ màu) để tạo chiều sâu sân khấu thay vì giữ một mảng phẳng suốt 8 giây.

## Khi Nào Dùng Từng Loại Nền (Bước 2)

| `background.type` | Khi nên chọn | Lưu ý kỹ thuật |
| :--- | :--- | :--- |
| `radial_gradient` | Mặc định khuyến nghị cho mọi nền studio (cả sáng lẫn tối) | Đặt `centerY` trùng tâm máy (`0.62` ở `bottom_peek`, `0.38` ở `top_heavy`), `radius: 0.72-0.88` để tạo quầng đèn tách bóng rõ. |
| `mesh_gradient` | Chuyển hồi Demo, chiến dịch năng động hoặc tông cát/bạch kim đa sắc | Chọn 4 góc cùng nhiệt màu, đủ tương phản cho chữ không cần hộp bọc. |
| `image` | Cần điểm nhấn kiến trúc, tia sáng chéo, vân đá/kính mờ hoặc ảnh studio AI | Xử lý `blur`, `dim`, `vignette` và `edgeScrims` theo công thức bên dưới để nổi máy và sạch chữ. |
| `linear_gradient` | Nền sáng chuyển độ nhẹ từ trên xuống dưới | Giữ chênh lệch sáng mượt để không tạo dải banding sau nén H.264. |
| `solid` | Chỉ dùng khi cần nền sáng trung tính hoàn toàn (`[245, 247, 250]`) | Tránh `solid` đen/rất tối (`luminance < 0.03`) vì máy đen sẽ mất viền. |

## Công Thức Xử Lý Ảnh Nền Studio & Ảnh AI (`background.type: "image"`)

Ảnh hậu cảnh có ánh sáng định hướng (tia đèn chéo, phông kiến trúc mờ, bề mặt đá mịn) tạo điểm nhấn cao cấp hơn nền trơn. Thiết lập chuẩn:

- `blur`: `8` đến `16` với ảnh ánh sáng studio trừu tượng; `16` đến `28` với ảnh cảnh thật nhiều chi tiết.
- `dim`: `0.0` đến `0.15` nếu ảnh nền sáng đặt chữ tối; `0.35` đến `0.50` nếu ảnh nền tối đặt chữ trắng.
- `vignette`: `0.15` đến `0.30` để gom ánh nhìn vào chiếc điện thoại ở trung tâm.
- Khi đặt chữ lên ảnh nền `image`, thêm `edgeScrims` cùng tông nền (sáng hoặc tối) phủ trọn vùng chữ: `[{ position: "top", opacity: 0.60, heightRatio: 0.50 }]` cho `top_safe` hoặc `[{ position: "bottom", opacity: 0.60, heightRatio: 0.50 }]` cho `bottom_safe` để bảo đảm WCAG mà không bọc hộp quanh chữ.

## Lớp Quầng Sáng Môi Trường (`backgroundOrbs[]`)

Từ `v2.2`, có thể tạo chiều sâu studio sạch kiểu Apple trực tiếp bằng JSON mà không cần vẽ ảnh PNG nền bên ngoài:

- Khai báo `backgroundOrbs` ở cấp `scene` để giữ nhất quán một không gian thị giác xuyên suốt video (ví dụ nền `solid [245, 247, 250]` kèm 2 quầng pastel mềm ở góc trên-trái và góc dưới-phải với `opacity: 0.14-0.22`, `radius: 0.38-0.55`).
- Trên các cảnh muốn lật nền đơn sắc toàn khung (như thẻ đếm số nổi bật), đặt `"backgroundOrbs": []` ngay trong cảnh đó để tắt quầng sáng cục bộ.
- Có thể thêm `driftX` / `driftY` nhỏ (`0.02-0.05`) để quầng sáng trôi chậm theo thời gian mà không làm mất khóa cache Bước 1.
