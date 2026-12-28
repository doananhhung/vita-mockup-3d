# Thành Phần Khởi Tạo & Định Hướng Thẩm Mỹ (`recipes`, `v5.2.0`)

Không sao chép cứng một kịch bản JSON cố định cho mọi thương hiệu. Dùng `npx vita-mockup-3d grammars` và `npx vita-mockup-3d schema [scene|shot|overlay|audio]` để lắp ghép tự do theo bảng màu, nhịp điệu và tính năng thật đo từ `analyze-app --deep`.

## 1. 5 Định Hướng Ánh Sáng & Bảng Màu Tham Khảo

Có thể gọi `getRecipeTemplate("<id>")` khi cần một bộ khung trung tính 3 hồi để kiểm thử nhanh, hoặc chỉ mượn cặp `lighting.preset` + `typographyPreset` rồi tự thiết kế cảnh quay mới. Toàn bộ 5 cấu hình đã hiệu chỉnh tách khối cho mẫu máy **Black Titanium**.

| Mã định hướng (`id`) | Nhóm cảm xúc thẩm mỹ | Ánh sáng (`lighting.preset`) | Bộ chữ (`typographyPreset`) | Phong cách nền có điểm nhấn |
| :--- | :--- | :--- | :--- | :--- |
| `apple_minimal` | Tinh gọn, sạch, kiến trúc | `studio_bright` | `minimal_keynote` | Radial studio sáng sạch trung tính |
| `fintech_trust` | Tin cậy, chuẩn mực, lạnh | `studio_bright` | `editorial_clean` | Bạch kim ánh băng `radial_gradient` + `mesh_gradient` |
| `warm_lifestyle` | Ấm áp, thủ công, đời sống | `soft_editorial` | `editorial_serif` | Cát kem ấm `radial_gradient` + `mesh_gradient` |
| `tech_dark` | Chuyên sâu, tương phản cao | `dramatic_rim` | `editorial_clean` | Dark studio có quầng đèn tách viền sau lưng máy |
| `genz_dynamic` | Sôi động, rực rỡ, trẻ trung | `dual_color_accent` | `bold_campaign` | `mesh_gradient` + `radial_gradient` sâu bắt ánh rim kép |

## 2. Khối Lắp Ghép Đa Hồi Phi Khuôn Mẫu

Chọn và đảo thứ tự các khối bên dưới tùy theo thời lượng (`8s` đến `30s`) và điểm nhấn thật của ứng dụng (không bắt buộc dùng đủ 8 khối hay giữ cùng 1 thứ tự):

| Vai trò khối | Loại cảnh & Nguyên thủy gợi ý | Mục tiêu thị giác |
| :--- | :--- | :--- |
| **Mở đầu (Hook)** | `kind: "footage"` hoặc `kind: "graphic"` (`backgroundOrbs[]`, `headline` lớn) | Đặt tình huống hoặc câu hỏi gợi mở ngay 1.5s đầu. |
| **Giới thiệu sản phẩm** | `kind: "device"` (`hero_large`, `hero_three_quarter`, `bottom_bleed_hero`, hoặc `blurKeyframes`) | Khoe tổng thể giao diện thật với kích thước đủ đọc. |
| **Cận cảnh chất liệu 3D** | `kind: "device"` (`low_angle_pitch_reveal`, `diagonal_macro_glide`, `flat_lay_glide`, sạch chữ) | Tạo nhịp thở thị giác, khoe cạnh máy và ánh kính studio. |
| **Phóng đại / Giải thích dữ liệu** | `lens_magnifier`, `donut_chart`, `counter` (`standard` hoặc `odometer_roll`), `callout_pointer` + DOF `blurKeyframes` | Làm rõ 1 con số hoặc chi tiết nhỏ trên màn hình thật. |
| **Tương tác / Luồng thao tác** | `ui_popout` (`tactile_card` hoặc `neon_frame`), `tap_ripple`, `route_trace`, `pulse_beacon`, `shockwave_ring` | Diễn giải đúng hành động chạm, bật tắt hoặc di chuyển. |
| **Đội hình nhiều thiết bị** | `shot.devices[]` (2 đến 3 máy kèm `zIndex` và góc lệch) | So sánh trước/sau, sáng/tối hoặc nhiều màn hình song song. |
| **Cận cảnh tràn biên** | `top_bleed_macro` hoặc `bottom_bleed_hero` kèm vị trí chữ đối lập | Tạo tương phản cỡ cảnh thay vì lặp toàn thân. |
| **Kết thương hiệu (Endcard)** | `kind: "graphic"` hoặc `kind: "footage"` (`logo` sạch nền, `char_blur_in`, `cta_pill`) | Chốt dấu ấn thương hiệu và lời kêu gọi rõ ràng. |

Chạy `npx vita-mockup-3d compose --help` hoặc `compose-from-app --help` chỉ khi cần khung nháp nhanh, sau đó luôn rà lại bố cục, góc máy, hiệu ứng và lời thoại cho đúng bản sắc riêng của thương hiệu.
