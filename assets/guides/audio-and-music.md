# Âm Thanh 3 Rãnh, SFX Theo Mốc & Ducking (`audio-and-music`)

## Mức Âm Lượng Chuẩn Cho Bộ Trộn Âm Thanh (`audio`)

| Rãnh (`audio.*`) | Khi có giọng đọc (`voiceover`) | Khi không có giọng đọc | Lưu ý |
| :--- | :--- | :--- | :--- |
| `voiceover.volumeDb` | `0 dB` | Không dùng | `fadeInSec: 0.05`, `fadeOutSec: 0.1`, chỉnh `startSec` khớp cảnh mở lời. |
| `bgm.volumeDb` | `-14` đến `-18 dB` | `-10` đến `-12 dB` | Mặc định `loop: true`, `fadeInSec: 0.4`, `fadeOutSec: 0.8`. |
| `clipAudio.volumeDb` | `-18` đến `-24 dB` hoặc `enabled: false` | `-10` đến `-14 dB` | Tắt nếu bản quay màn hình có tạp âm micro. |
| `sfx[].volumeDb` | `-8` đến `-12 dB` | `-4` đến `-8 dB` | Tối đa `16` hiệu ứng ngắn (`pop`, `click`, `whoosh`, `chime`) gắn đúng giây `startSec`. |

## Rãnh Hiệu Ứng Theo Mốc Thời Gian (`audio.sfx[]`)

Dùng `audio.sfx[]` để nhấn đúng khoảnh khắc thị giác (như tiếng `whoosh` lúc `slide_up`, tiếng `pop` khi thẻ `callout` bật nổi, hoặc tiếng `chime` lúc xác nhận thành công):

- Mỗi mục nhận `{ path, startSec, volumeDb, fadeInSec, fadeOutSec }`.
- Hệ thống tự xác thực tệp trước Bước 1 (lỗi ngay nếu tệp rỗng hoặc hỏng) và dùng `adelay` + `apad` + `atrim` nên SFX ngắn không bao giờ làm cắt ngắn video.

## Cơ Chế Tự Hạ Nhạc Khi Có Lời (`ducking`)

Khi cả `audio.bgm` và `audio.voiceover` đều hoạt động và `ducking.enabled !== false`, bộ trộn FFmpeg tự chạy `sidechaincompress`:

- Ngưỡng khuyên dùng: `thresholdDb: -26`, `ratio: 6`, `attackMs: 25`, `releaseMs: 260`.
- Hệ thống tự đệm im lặng `apad` cho toàn bộ rãnh nên nhạc ngắn (`loop: false`) hoặc tiếng clip ngắn không bao giờ làm cắt cụt khung hình video.
- Video có nhạc hoặc giọng đọc được tự chỉnh về `-14 LUFS`, mức của nền tảng xã hội. Đặt `normalizeLoudness: false` để giữ mức âm lượng bạn chọn.

## Công Thức Viết Prompt Cho Công Cụ `Generate music`

Viết prompt tiếng Anh ngắn theo khung 4 yếu tố: `[Genre & Mood] + [Tempo BPM] + [Core Instruments] + [Production Constraints]`.

- **Tối giản kiểu Apple / Tech:** `"Minimalist modern tech commercial, clean warm synth plucks, subtle percussive pulse, 118 BPM, crisp studio mix, spacious, no vocals, instrumental"`
- **Tài chính tin cậy:** `"Confident refined corporate electronic, soft marimba and deep warm bass, steady 112 BPM groove, understated luxury, no vocals, instrumental"`
- **GenZ năng động:** `"Upbeat futuristic hyper-clean pop beat, snappy claps, punchy synth bass, 124 BPM, energetic drops on the beat, no vocals, instrumental"`
- **Đời sống tông ấm:** `"Warm acoustic indie lo-fi commercial, gentle nylon guitar, soft Rhodes piano, light brush drums, 96 BPM, inviting sunrise mood, no vocals, instrumental"`

Sau khi nhận tệp nhạc, gán cùng số BPM vào `beatSync: { bpm: <BPM> }` để các mốc chuyển cảnh khớp nhịp.
