# Âm Thanh 3 Rãnh, Khớp Giọng Đọc & Loudness 48 kHz (`audio-and-music`, `v4.0.0`)

## Mức Âm Lượng Chuẩn Cho Bộ Trộn Âm Thanh (`audio`)

| Rãnh (`audio.*`) | Khi có giọng đọc (`voiceover`) | Khi không có giọng đọc | Lưu ý |
| :--- | :--- | :--- | :--- |
| `voiceover.volumeDb` | `0 dB` | Không dùng | `fadeInSec: 0.05`, `fadeOutSec: 0.1`, chỉnh `startSec` khớp cảnh mở lời. |
| `bgm.volumeDb` | `-14` đến `-18 dB` | `-10` đến `-12 dB` | Mặc định `loop: true`, `fadeInSec: 0.4`, `fadeOutSec: 0.8`. |
| `clipAudio.volumeDb` | `-18` đến `-24 dB` hoặc `enabled: false` | `-10` đến `-14 dB` | Tắt nếu bản quay màn hình có tạp âm micro. |
| `sfx[].volumeDb` | `-8` đến `-12 dB` | `-4` đến `-8 dB` | Tối đa `32` cue; hỗ trợ `sfx[].preset` (`tap_soft`, `lock_click`, `whoosh_short`, `pop_elevate`, `shutter_close`, `brand_chime`). |

## Căn Nhịp Giọng Đọc Không Cần `words[]` (`analyze-voice` & `align-voice --audio`)

Trong Vita Dream Sandbox, công cụ `transcribe_audio` hiện không trả về mảng `words[]`. `v4.0.0` xử lý trực tiếp bằng FFmpeg `silencedetect`:

1. **Dò đoạn có tiếng nói:** `npx vita-mockup-3d analyze-voice ./vo.wav` (mặc định `noiseDb: -32`, `minSilenceSec: 0.25`, `paddingSec: 0.04`). Tự xử lý khoảng lặng đầu/cuối, khoảng lặng chưa đóng ở cuối tệp và đoạn nói liền không có khoảng lặng.
2. **Căn văn bản vào các nhịp nói:** `npx vita-mockup-3d align-voice ./transcript.json --audio ./vo.wav --scene ./scene.v1.json --out ./scene.v1.aligned.json`. Hàm `distributeTextAcrossVoiceBeats` giữ nguyên 100% từ và dấu tiếng Việt, sinh timestamp đơn điệu tăng.
3. **Đồng bộ thời lượng video:** Bật `transitionTimingMode: "preserve_total"` để `outputDurationSec` khớp đúng tổng thời lượng dự kiến của các cảnh (tránh hụt thời lượng do `overlap` chuyển cảnh). Nếu `voiceover.startSec + durationSec > outputDurationSec + 0.5`, bộ `critique` sẽ báo cảnh báo `AUDIO_EXCEEDS_VIDEO_DURATION`.

## Rãnh Hiệu Ứng Theo Mốc Thời Gian (`audio.sfx[]`)

- Mỗi mục nhận `{ path, startSec, volumeDb, fadeInSec, fadeOutSec }` hoặc dùng `preset` có sẵn (tối đa `32` cue).
- Hệ thống tự xác thực tệp trước Bước 1 và dùng `adelay` + `apad` + `atrim` nên SFX ngắn không bao giờ làm cắt cụt video.

## Cơ Chế Ducking & Chuẩn Đầu Ra `48 kHz` Stereo

Khi cả `audio.bgm` và `audio.voiceover` đều hoạt động và `ducking.enabled !== false`, bộ trộn FFmpeg chạy `sidechaincompress` (khuyên dùng `thresholdDb: -26`, `ratio: 6`, `attackMs: 25`, `releaseMs: 260`).

Đặt `normalizeLoudness: true` khi cần chuẩn `-14 LUFS` cho nền tảng xã hội. Ở `v4.0.0`, chuỗi lọc tự nối `,aformat=sample_rates=48000:channel_layouts=stereo` ngay sau `loudnorm=I=-14:TP=-1.5:LRA=11`, đảm bảo tệp đầu ra luôn là **`48000` Hz stereo** ngay cả trên FFmpeg 9+.

## Công Thức Viết Prompt Cho Công Cụ `Generate music`

Dùng khung 4 yếu tố bằng tiếng Anh: `[Genre & Mood] + [Tempo BPM] + [Core Instruments] + [Production Constraints]`.

- **Tối giản kiểu Apple / Tech:** `"Minimalist modern tech commercial, clean warm synth plucks, subtle percussive pulse, 118 BPM, crisp studio mix, spacious, no vocals, instrumental"`
- **Tài chính tin cậy:** `"Confident refined corporate electronic, soft marimba and deep warm bass, steady 112 BPM groove, understated luxury, no vocals, instrumental"`
- **GenZ năng động:** `"Upbeat futuristic hyper-clean pop beat, snappy claps, punchy synth bass, 124 BPM, energetic drops on the beat, no vocals, instrumental"`
- **Đời sống tông ấm:** `"Warm acoustic indie lo-fi commercial, gentle nylon guitar, soft Rhodes piano, light brush drums, 96 BPM, inviting sunrise mood, no vocals, instrumental"`

Chỉ sinh 1 bản BGM phù hợp cho mỗi video ngắn để tiết kiệm ngân sách, rồi gán cùng BPM vào `beatSync: { bpm: <BPM> }`.
