# Quy Trình Tương Tác & Dựng Video 3 Bước (`workflow`)

Khi ghép clip toàn khung, phóng to vùng UI hoặc sửa từng cảnh, xem [quy trình sequence](../../docs/sequence.md). Giữ nguyên dự án 2.0 hiện có.

## Bắt Đầu Từ Yêu Cầu Của Người Dùng

1. **Tạo mới:** đọc `guide creative-direction`, tự chọn ý tưởng rồi dựng. Chọn luồng dựng theo mục "Make an ad" trong `AGENT_GUIDE.md`.
2. **Tạo biến thể:** xác định điều được đổi và điều phải giữ, rồi chỉ đổi đúng phần đó.
3. **Chỉnh sửa:** giữ nguyên phần đã duyệt, không lập lại ý tưởng hay kịch bản.

Mặc định tự làm, và nêu các giả định về tỷ lệ, thời lượng, âm thanh khi giao. Chỉ hỏi một vòng ngắn, tối đa 3 đến 4 câu, khi người dùng muốn tham gia chọn hoặc thiếu thông tin làm đổi thông điệp mà nguồn không trả lời được.

**Số liệu và lời khẳng định:** câu chữ trong ngoặc vuông `[...]` ở mọi mẫu là chỗ trống, phải thay hết trước khi render. Mọi con số và lời khẳng định (tỷ lệ, tốc độ, giá, "miễn phí", đánh giá) chỉ được lấy từ người dùng hoặc từ những gì nhìn thấy trong bản quay. Không có thì viết câu không có số, không tự nghĩ ra.

## Trình Tự Thực Thi Chuẩn

Nếu đã có cảnh và yêu cầu nghiệm thu rõ ràng, dùng trực tiếp scene.json và tài nguyên được giao. Với bản npm, xem docs/dream-npm.md trong thư mục package. Kiểm tra phiên bản bằng `await getBuildInfo()` trước khi chuyển kết quả sang JSON. Nếu thấy `{}`, kiểm tra lại lệnh gọi bất đồng bộ trong cùng dự án.

1. Chạy `npx vita-mockup-3d preflight` và `npx vita-mockup-3d inspect <clip.mp4>` một lần đầu phiên để xác nhận thời lượng, VFR và rãnh âm thanh.
2. Tra nhanh chủ đề cần chỉnh (`npx vita-mockup-3d guide <topic>`) thay vì đoán thông số 3D hay phối màu.
3. Tạo tệp phiên bản `scene.v1.json` (không ghi đè bản đã duyệt; mỗi lần sửa tăng lên `scene.v2.json`, `scene.v3.json`).
   Tự viết cảnh theo ý tưởng đã chọn. Cần bản đầu thật nhanh thì có thể dùng `direct --draft <clip> --save brief.json`, điền ý nghĩa từng thay đổi và câu chữ, rồi `direct brief.json --save scene.v1.json`. Lỗi về vị trí, thời điểm và độ dài để `improve` sửa; xem mục "Make an ad" trong `AGENT_GUIDE.md`.
4. Chạy `npx vita-mockup-3d validate scene.v1.json --critique --safe-zone tiktok` để bắt sớm lỗi chữ đè máy, thiếu tương phản, hoặc lọt vùng nút che.
5. Xuất lưới 3x3 kiểm tra bằng mắt trước khi render MP4: `npx vita-mockup-3d contact-sheet --scene scene.v1.json --out sheet.v1.png --safe-zone tiktok`.
   Đánh dấu lúc mỗi tên sản phẩm, giá hoặc trạng thái trên màn hình thay đổi. Dùng các mốc này khi kiểm tra MP4.

6. Xuất nhanh bản nháp `--draft` khi cần duyệt chuyển động, sau đó xuất MP4 thành phẩm.
7. Trước khi giao, xem từng khung quanh mốc chuyển trạng thái và hai đầu mỗi dòng chữ trên MP4. Đối chiếu chữ với UI theo `guide storytelling-and-copy`. Sửa chữ hoặc thời điểm nếu lệch, xuất và kiểm tra lại.

## Vòng Lặp Tự Nhận Lỗi & Đối Chiếu Thị Giác (`v2.3.0`)

1. **Khi có video mẫu tham chiếu:** Chạy `npx vita-mockup-3d analyze-ref <ref.mp4> --out ref.png` để trích mốc cắt cảnh, bảng màu và độ sáng từng cảnh trước khi viết JSON.
2. **Khi người dùng báo lỗi ở một mốc giây:** Chạy `npx vita-mockup-3d probe --scene scene.v1.json --time <giây> --out probe.png` để render 1 khung Full HD phủ lưới tọa độ `0.1-0.9` và khung `overlayId` trong dưới 1 giây.
3. **Trước và sau khi vá `scene.v2.json`:** Chạy `npx vita-mockup-3d diff-scene scene.v1.json scene.v2.json` để biết đúng bước cần render lại và danh sách mốc giây cần đối chiếu, rồi chạy `npx vita-mockup-3d compare <a.mp4> <b.mp4> --out cmp.png --diff-mask` để xác minh thay đổi song song kèm điểm SSIM.

## Nguyên Tắc Tái Dùng Bộ Đệm 3 Bước

| Bước | Thành phần quyết định cache | Khi chỉnh sửa |
| :--- | :--- | :--- |
| Bước 1 (3D & Ánh sáng) | Thiết bị, độ phân giải, `viewport` / `framing`, `shots[]` & `devices[]`, góc quay, đèn, bóng | Chỉ chạy lại đúng thiết bị/cảnh thay đổi; cảnh `kind: "graphic"` bỏ qua Bước 1 (`0ms`). |
| Bước 2 (Màn hình & Nền) | Clip màn hình, `screenSegment`, phản chiếu kính, `background`, `backgroundOrbs`, `blurKeyframes`, `opacityKeyframes` | Giữ nguyên Bước 1, chỉ ghép lại Bước 2. |
| Bước 3 (Chữ & Âm thanh) | `overlays` (bao gồm `donut_chart`, `counter`, `callout`, `keyframes` 2D), `typographyPreset`, `edgeScrims`, `transitionIn`, `audio` & `sfx[]` | Trúng đệm Bước 1 và Bước 2, chỉ chạy Bước 3 trong vài giây. |

## Phối Hợp Công Cụ Hệ Sinh Thái Vita

- Tạo ảnh nền bằng `Generate images`, sau đó đưa vào `background.type: "image"` kèm `blur`, `dim`, `vignette`.
- Tạo nhạc nền không lời bằng `Generate music` rồi nối vào `audio.bgm`.
- Tạo giọng đọc tiếng Việt bằng `Generate speech` rồi nối vào `audio.voiceover` (tự bật `ducking` hạ nhạc khi có lời).
