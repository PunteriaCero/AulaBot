# Buzzer sound-string formats (RTTTL / MML) on Arduino/ESP32

Convention check: `docs/` had no `research/` folder, so this default path was used. No firmware/app code was edited.

## Conclusion
- The string format most likely meant is **RTTTL** (Ring Tone Text Transfer Language), e.g. `mario:d=4,o=5,b=100:16e6,16e6,32p,8e6`. It is a *library* format, not part of Arduino core or the ESP32 core.
- **MML** (`T120 O4 C D E`): no first-party Arduino or Espressif parser or doc was found or verified. Treat it as unverified/out of scope.
- Both formats reduce to the same primitive: a sequence of (frequency Hz, duration ms), with 0 Hz as a rest.

## Primary sources
1. Arduino `tone()` reference: https://github.com/arduino/reference-en/blob/master/Language/Functions/Advanced%20IO/tone.adoc (rendered: https://docs.arduino.cc/language-reference/en/functions/advanced-io/tone/)
   - Generates a 50% duty square wave at a given frequency on a pin. The pin "can be connected to a piezo buzzer or other speaker".
   - `duration` is optional (ms). Only one tone can play at a time. It is non-blocking, and `noTone()` stops it.
   - Params: `frequency` is an `unsigned int` in Hz, and `duration` is an `unsigned long` in ms.
2. ESP32 Arduino core `Tone.cpp`: https://github.com/espressif/arduino-esp32/blob/master/cores/esp32/Tone.cpp
   - Provides `tone(pin, frequency, duration)` and `noTone(pin)` on the LEDC peripheral, via a FreeRTOS queue and task. It attaches LEDC at 10-bit resolution, calls `ledcWriteTone`, then `delay(duration)` and `ledcWriteTone(pin, 0)`.
   - Duration `0` means "call `noTone` manually".
   - If a tone is active on another pin, `tone()` logs an error and does nothing.
3. ESP32 core LEDC API: https://github.com/espressif/arduino-esp32/blob/master/cores/esp32/esp32-hal-ledc.h
   - `ledcWriteTone(pin, freq)` sets a 50% duty tone, and `freq == 0` sets duty 0.
   - `ledcWriteNote(pin, note_t, octave)` is also available.
   - Channels that share a timer share the frequency, and `ledcChangeFrequency` affects all channels on that timer. Frequency is therefore per timer, not per channel.
4. NonBlockingRTTTL (first-party library repo): https://github.com/end2endzone/NonBlockingRTTTL (README, `src/NonBlockingRtttl.cpp`, `library.properties`)
   - API: `rtttl::begin(pin, song)`, `rtttl::play()` (call it every `loop()`), `rtttl::isPlaying()`, `rtttl::done()`, `rtttl::stop()`.
   - The `.cpp` contains `#ifdef ESP32` branches for core 3.x (`ledcAttach` / `ledcWriteTone`) and core 2.x (`ledcAttachPin` / channel 0). Both branches **ignore the `duration` argument** and use their own timing. The core 2.x branch supports only one pin.
   - It parses `d=` (default duration), `o=` (default octave, accepts 3-7), `b=` (bpm), then notes `[dur]note[#][.][octave]` and `p` for a pause. It computes `wholenote = 60000/bpm*4`, `duration = wholenote/num`, and a dot adds 50%.
   - `library.properties` has `architectures=*`.
   - The README states it was tested only on Linux and Windows x86/x64 (platform list), which is an ESP32 caveat. The README itself says it is a port of an older Tone-library example.
   - The parser is by-hand C: it skips the name up to `:` without bounds checks, so malformed strings are a risk.

## Syntax examples (RTTTL)
- `name:d=4,o=5,b=140:8g6,16p,16g.6,2a#6`
- Header fields: `d` is the default duration (1, 2, 4, 8, 16, 32), `o` is the default octave, `b` is the tempo.
- Note tokens: `8e6` is an eighth note E in octave 6, `a#` is A-sharp, `g.6` is a dotted G in octave 6, and `p` is a pause.

## Compatibility matrix
| | ESP32 Arduino core | Passive buzzer | Active buzzer |
|---|---|---|---|
| `tone()`/LEDC | Yes, via LEDC (core `Tone.cpp`, `ledcWriteTone`) | Yes, pitch follows frequency | Plays one fixed pitch, because it has its own oscillator (general hardware behaviour, not from the cited docs) |
| RTTTL via NonBlockingRTTTL | Has ESP32 code paths for core 2.x and 3.x | Intended use | Melody not audible; only on/off rhythm |
| MML | No first-party support found | Needs a custom parser | Same limit as above |

Arduino's reference says the `tone()` pin connects to a "piezo buzzer or other speaker". It does not discuss active vs passive; the active-buzzer row is background knowledge, not source-verified.

## Limitations
- One tone at a time (Arduino `tone()`; the ESP32 core also refuses a second pin). RTTTL is monophonic.
- The ESP32 core `tone()` call returns immediately; a task does the `delay(duration)`, and a 128-entry queue buffers requests.
- Arduino's reference says tones below 31 Hz are not possible on AVR. That is an AVR/Tone-library note and not an ESP32 limit.
- RTTTL's `o=` accepts only octaves 3-7 in this library. Its frequency table runs from C4 to B7 (notes 1-48), and the 0 entry is silence.
- LEDC timer sharing: other PWM users on the same timer (servo at 50 Hz, for example) change or conflict with the buzzer frequency.

## Impact on this project
- Schema today: `set_buzzer` is `{ targetId, state: boolean }` (`packages/schema/src/index.ts:113`). Peripheral types are `buzzer` and `passive_buzzer` (`packages/schema/src/index.ts:63-64`).
- Firmware today: the buzzer is attached to LEDC at a fixed 2000 Hz, 16-bit. It is driven on/off with duty 32767 or 0, via `ledcAttachChannel` and `ledcWrite` (`firmware/esp32-base/src/main.cpp:191-216`). There is no frequency or duration control, so a melody cannot play yet.
- Semantics for a future feature:
  - Model a melody as notes of `{freqHz, durationMs}`, with `freqHz = 0` as a rest.
  - Parse RTTTL on the PWA/host side into that array. This avoids on-device parsing risks and keeps the wire protocol format-agnostic.
  - On firmware, change frequency with `ledcWriteTone` (or `ledcChangeFrequency` plus duty). Schedule note ends non-blockingly with `millis()`, so the cooperative loop isn't blocked.
  - Avoid the core `tone()` here, because it uses its own LEDC attach and a global "one pin" state that can conflict with the existing `ledcAttachChannel` setup.
  - `passive_buzzer` is the correct type for melodies. The `buzzer` type should be treated as on/off only, with a docs note.
  - Add a max note count and string length to the schema, and validate.

## Gaps
- No official MML spec or Arduino/ESP32 first-party MML parser was found. Not searched exhaustively.
- The RTTTL format has no first-party specification; the best primary source is the library implementation above. The ESP32 core docs-site pages were not verified (the raw `.rst` URL returned 404); the core headers and sources were used instead.
- The library README lists only Linux and Windows as tested platforms. ESP32 support is evidenced by source only, not by tests. It was not compiled for this project.
