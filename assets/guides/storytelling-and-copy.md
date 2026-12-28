# Kể chuyện và viết lời quảng cáo (`storytelling-and-copy`)

Máy tính được góc quay, thời lượng và chỗ đặt chữ. Chọn điều đáng kể và viết lời là việc của người làm hoặc Agent. Tài liệu này giúp phần đó. Phần viết chữ dựa trên hướng dẫn của Hùng Đoàn trong bản 2.5.0.

## Đối chiếu chữ quảng cáo với màn hình

Với mỗi dòng chữ mô tả trạng thái cụ thể, xác định chi tiết nào trên màn hình chứng minh điều đó. Tên màu phải khớp cả lựa chọn và màu xe. Giá phải đúng phiên bản sản phẩm. Chỉ hiện “Đã thanh toán” khi giao diện xác nhận thành công.

1. Xác định lúc trạng thái bắt đầu và kết thúc trong clip nguồn. Sau khi cắt, đổi tốc độ hoặc giữ hình, đối chiếu lại theo thời gian của MP4 xuất ra.
2. Xem khung đầu và cuối còn thấy chữ, kể cả lúc chữ mờ dần. Xem từng khung quanh mỗi lần UI đổi trong khoảng đó. Kiểm tra cả khi camera phóng to hoặc chữ che nhãn gốc.
3. Nếu chữ xuất hiện sớm, lùi thời điểm hiện. Nếu UI đổi trước khi chữ biến mất, kết thúc chữ sớm hơn. Bỏ nhãn lặp lại khi người xem đã đọc được trên màn hình. Nếu chưa đủ căn cứ, dùng lời trung tính hoặc hỏi lại.
4. Render lại và ghi mốc đã kiểm tra cùng chỗ còn nghi ngờ. Lặp lại sau khi đổi clip, camera, nhịp cắt hoặc nội dung chữ.

Ví dụ ở 30 fps, nếu khung 52 và 53 còn là Sky Blue, khung 54 mới đổi sang Urban Mint thì nhãn Urban Mint chỉ được xuất hiện từ giây 1,8. Để xem từ khung 52 đến khung 55, đếm từ 0, chạy lệnh sau với tên MP4 thực tế.

```sh
ffmpeg -v error -i output.mp4 -vf "select='between(n,52,55)'" -fps_mode passthrough -start_number 52 check-%03d.png
```

`validate --critique` kiểm tra bố cục. `moments --confirm` ghi nhận các mốc. Cả hai đều chưa xác minh được ý nghĩa của câu chữ.

## Chọn điều để kể

Chọn ý tưởng theo `guide creative-direction` trước. Phần này dành cho video giới thiệu một tính năng, theo hướng vướng mắc → thao tác → kết quả. Ý tưởng khác thì dùng phần viết lời và đối chiếu chữ, không cần theo hướng này.

Đừng đi lần lượt từng tab. Xem `analyze-app`, rồi trả lời ba câu:

1. Người xem đang vướng chuyện gì, ngay hôm nay?
2. Thao tác nào trong bản quay gỡ chuyện đó?
3. Màn hình nào chứng minh là đã xong? Đó là kết quả (`"kind": "result"`), và video phải cho thấy nó.

Với video giới thiệu một tính năng, một kết quả và một đến ba thao tác dẫn tới nó thường là đủ. Bảng dưới là các phần trong brief của `direct`.

| Phần trong brief | Vai trò | Ví dụ cho một app gửi xe |
| :--- | :--- | :--- |
| `hook` | một đến ba chữ rất ngắn, đúng tình huống của người xem | "Trễ rồi" / "còn tìm chỗ?" |
| `problem` | điều bực mình khi chưa có app | "Vòng thêm *lần nữa*?" |
| `promise` | điều người xem nhận được, không phải tên tính năng | "Biết chỗ trống *trước khi tới*" |
| `moments` | nói thêm điều hình chưa nói; "" nếu hình đã đủ rõ | "Giữ chỗ" |
| `strengths` | một câu ngắn để nghỉ mắt | "Cổng tự mở" (chỉ khi app làm được) |
| `cta` | việc làm tiếp theo, gọi đúng tên | "Giữ chỗ gần đây" |

## Viết lời

| Tránh | Nên viết |
| :--- | :--- |
| Tên tính năng: "Theo dõi chỉ số" | Điều người dùng cảm nhận: "Biết đêm qua bạn ngủ đủ chưa" |
| Gộp nhiều ý: "Tính năng X, Y, Z trong tầm tay" | Một ý rõ nhất |
| Tự khen: "Trải nghiệm đỉnh cao", "Giao diện hiện đại" | Để hình tự chứng minh, không viết |
| Khẩu hiệu chung: "Một chạm cho mọi hóa đơn" | Việc cụ thể mà bản quay cho thấy |
| "Khám phá ngay", "Tìm hiểu thêm" | Động từ của chính app: "Giữ chỗ gần đây" |

- Hai đến sáu từ một dòng, tối đa hai dòng. Đọc thành tiếng: vấp thì viết lại.
- Không mở nhiều câu liên tiếp bằng cùng một động từ.
- Con số, giá, "miễn phí", "nhanh nhất" chỉ dùng khi người dùng đưa hoặc nhìn thấy trong bản quay.
- Tô màu nhấn bằng `*...*` cho đúng từ mang ý chính, không tô cả câu.

## Tự hỏi trước khi render

1. Nếu câu chuyện dựa vào hình: tắt tiếng, xem bảng khung hình, có hiểu app làm gì và được gì không?
2. Lời đã dùng điều riêng của app này chưa, hay gắn vào app nào cũng được?
3. Mỗi cảnh có thêm điều gì cho câu chuyện hoặc cảm xúc không? Không thì cân nhắc bỏ.
