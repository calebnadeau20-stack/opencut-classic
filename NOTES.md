# Clean Audio — Page Freeze Fix

## What was wrong

Clicking **Remove Silences** or **Remove Fillers** froze the browser ("Page Unresponsive") at "Extracting audio... 5%" with a Photo Booth `.mov` file.

The extraction pipeline had three compounding problems:

1. **Microtask starvation in the mediabunny `for await` loop.**
   `resolveAudioBufferForAsset` decodes video audio via `for await (const { buffer } of sink.buffers(0))`. If mediabunny delivers buffers as already-resolved promises, the entire loop runs inside the microtask queue — the browser's event loop never gets a turn to process input or paint. For longer files, this alone causes "Page Unresponsive".

2. **Synchronous per-sample loops at 44 kHz stereo.**
   After decoding, `interleaveAudioBuffer` and `createWavBlob` each iterate over every sample synchronously, writing a 16-bit WAV via `DataView.setInt16`. For even a 30-second clip at 44100 Hz stereo, that's ~2.6 million iterations on the main thread.

3. **Unnecessary WAV roundtrip.**
   The pipeline went: `AudioBuffer (44 kHz stereo) → WAV blob → `decodeAudioData` back → 16 kHz mono Float32Array`. Transcription only needs 16 kHz mono, so the stereo 44 kHz intermediate was pure waste.

## What changed

**`apps/web/src/media/audio.ts`**

Added `extractAudioForTranscription` — a transcription-specific extraction path that:
- Calls a new local `resolveAudioForTranscription` with a `setTimeout(0)` yield every 8 chunks, breaking microtask starvation.
- Feeds all decoded source buffers (at their native sample rates) into a single-channel `OfflineAudioContext` at 16 kHz. `OfflineAudioContext.startRendering()` auto-resamples and runs in a background thread — no main-thread blocking.
- Returns a mono `Float32Array` at `targetSampleRate` directly, skipping the WAV encoding/decoding roundtrip entirely.

**`apps/web/src/components/editor/panels/assets/views/clean-audio.tsx`**

Replaced the two-step `extractTimelineAudio` + `decodeAudioToFloat32` calls with a single `extractAudioForTranscription` call.
