# Âm Thanh 3 Rãnh, Khớp Giọng Đọc & Loudness 48 kHz (`audio-and-music`, `v5.2.0`)

## Mức Âm Lượng Chuẩn Cho Bộ Trộn Âm Thanh (`audio`)

| Rãnh (`audio.*`) | Khi có giọng đọc (`voiceover`) | Khi không có giọng đọc | Lưu ý |
| :--- | :--- | :--- | :--- |
| `voiceover.volumeDb` | `0 dB` | Không dùng | `fadeInSec: 0.05`, `fadeOutSec: 0.1`, chỉnh `startSec` khớp cảnh mở lời. |
| `bgm.volumeDb` | `-14` đến `-18 dB` | `-10` đến `-12 dB` | Mặc định `loop: true`, `fadeInSec: 0.4`, `fadeOutSec: 0.8`. |
| `clipAudio.volumeDb` | `-18` đến `-24 dB` hoặc `enabled: false` | `-10` đến `-14 dB` | Tắt nếu bản quay màn hình có tạp âm micro. |
| `sfx[].volumeDb` | `-8` đến `-12 dB` | `-4` đến `-8 dB` | Tối đa `32` cue; hỗ trợ `sfx[].preset` (`tap_soft`, `lock_click`, `whoosh_short`, `pop_elevate`, `shutter_close`, `brand_chime`). |

## Căn Nhịp Giọng Đọc Không Cần `words[]` (`analyze-voice` & `align-voice --audio`)

Trong Vita Dream Sandbox, công cụ `transcribe_audio` hiện không trả về mảng `words[]`. Engine xử lý trực tiếp bằng FFmpeg `silencedetect`:

1. **Dò đoạn có tiếng nói:** `npx vita-mockup-3d analyze-voice ./vo.wav` (mặc định `noiseDb: -32`, `minSilenceSec: 0.25`, `paddingSec: 0.04`). Tự xử lý khoảng lặng đầu/cuối, khoảng lặng chưa đóng ở cuối tệp và đoạn nói liền không có khoảng lặng.
2. **Căn văn bản vào các nhịp nói:** `npx vita-mockup-3d align-voice --text "Câu thoại..." --audio ./vo.wav --out ./vo-aligned.json` (hoặc truyền `--scene ./scene.v1.json`). Hàm `distributeTextAcrossVoiceBeats` giữ nguyên 100% từ và dấu tiếng Việt, sinh timestamp đơn điệu tăng.
3. **Đồng bộ thời lượng video:** Bật `transitionTimingMode: "preserve_total"` để `outputDurationSec` khớp đúng tổng thời lượng dự kiến của các cảnh (tránh hụt thời lượng do `overlap` chuyển cảnh). Nếu `voiceover.startSec + durationSec > outputDurationSec + 0.5`, bộ `critique` sẽ báo cảnh báo `AUDIO_EXCEEDS_VIDEO_DURATION`.

## Rãnh Hiệu Ứng Theo Mốc Thời Gian (`audio.sfx[]`)

- Mỗi mục nhận `{ path, startSec, volumeDb, fadeInSec, fadeOutSec }` hoặc dùng `preset` có sẵn (tối đa `32` cue).
- Hệ thống tự xác thực tệp trước Bước 1 và dùng `adelay` + `apad` + `atrim` nên SFX ngắn không bao giờ làm cắt cụt video.

## Cơ Chế Ducking & Chuẩn Đầu Ra `48 kHz` Stereo

Khi cả `audio.bgm` và `audio.voiceover` đều hoạt động và `ducking.enabled !== false`, bộ trộn FFmpeg chạy `sidechaincompress` (khuyên dùng `thresholdDb: -26`, `ratio: 6`, `attackMs: 25`, `releaseMs: 260`).

Đặt `normalizeLoudness: true` khi cần chuẩn `-14 LUFS` cho nền tảng xã hội. Chuỗi lọc tự nối `,aformat=sample_rates=48000:channel_layouts=stereo` ngay sau `loudnorm=I=-14:TP=-1.5:LRA=11`, đảm bảo tệp đầu ra luôn là **`48000` Hz stereo** ngay cả trên FFmpeg 9+.

## Tự Thiết Kế Nhạc Nền Riêng Cho Từng Thương Hiệu

Không tái sử dụng các prompt nhạc mẫu có sẵn. Tự viết prompt tiếng Anh mới bám sát cá tính thương hiệu, nhịp dựng và cảm xúc của video theo cấu trúc 4 yếu tố:

`[Genre & Mood matching brand identity] + [Tempo BPM matching cut cadence] + [Core Instruments fitting product energy] + [Production Constraints: instrumental, no vocals, crisp mix, spacious]`

Chọn tempo (BPM) từ chính tốc độ chuyển cảnh và giọng đọc dự kiến, sinh 1 bản BGM đồng nhất cho mỗi video ngắn, rồi gán đúng BPM đó vào `beatSync: { bpm: <BPM> }`.
