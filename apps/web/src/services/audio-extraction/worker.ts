import { Input, ALL_FORMATS, BlobSource, AudioBufferSink } from "mediabunny";

export type ClipInput = {
	file: File;
	assetType: "audio" | "video";
	startTimeSeconds: number;
	durationSeconds: number;
	trimStartSeconds: number;
	volume: number;
	muted: boolean;
	retimeRate: number;
};

export type ExtractionWorkerMessage =
	| {
			type: "extract";
			clips: ClipInput[];
			totalDurationSeconds: number;
			targetSampleRate: number;
	  }
	| { type: "cancel" };

export type ExtractionWorkerResponse =
	| { type: "progress"; progress: number; step: string }
	| { type: "complete"; samples: Float32Array }
	| { type: "no-audio" }
	| { type: "error"; error: string }
	| { type: "cancelled" };

const MIX_SAMPLE_RATE = 44100;

let cancelled = false;

self.onmessage = async (event: MessageEvent<ExtractionWorkerMessage>) => {
	const msg = event.data;

	if (msg.type === "cancel") {
		cancelled = true;
		self.postMessage({ type: "cancelled" } satisfies ExtractionWorkerResponse);
		return;
	}

	cancelled = false;
	const { clips, totalDurationSeconds, targetSampleRate } = msg;

	try {
		const unmutedClips = clips.filter((c) => !c.muted);
		if (unmutedClips.length === 0) {
			self.postMessage({ type: "no-audio" } satisfies ExtractionWorkerResponse);
			return;
		}

		self.postMessage({
			type: "progress",
			progress: 5,
			step: "Extracting audio...",
		} satisfies ExtractionWorkerResponse);

		const outputLength44k = Math.max(1, Math.ceil(totalDurationSeconds * MIX_SAMPLE_RATE));
		const mixCtx = new OfflineAudioContext(2, outputLength44k, MIX_SAMPLE_RATE);

		let decoded = 0;
		for (const clip of unmutedClips) {
			if (cancelled) {
				self.postMessage({ type: "cancelled" } satisfies ExtractionWorkerResponse);
				return;
			}

			const buffer = await decodeClipAudio({ file: clip.file, assetType: clip.assetType, mixCtx });
			decoded++;

			self.postMessage({
				type: "progress",
				progress: 5 + (decoded / unmutedClips.length) * 25,
				step: "Decoding audio...",
			} satisfies ExtractionWorkerResponse);

			if (!buffer) continue;

			const source = mixCtx.createBufferSource();
			source.buffer = buffer;
			source.playbackRate.value = Math.max(0.0625, Math.abs(clip.retimeRate));

			const gain = mixCtx.createGain();
			gain.gain.value = clip.volume;
			source.connect(gain);
			gain.connect(mixCtx.destination);

			source.start(clip.startTimeSeconds, clip.trimStartSeconds, clip.durationSeconds);
		}

		if (cancelled) {
			self.postMessage({ type: "cancelled" } satisfies ExtractionWorkerResponse);
			return;
		}

		self.postMessage({
			type: "progress",
			progress: 35,
			step: "Mixing audio...",
		} satisfies ExtractionWorkerResponse);

		const mixedBuffer = await mixCtx.startRendering();

		if (cancelled) {
			self.postMessage({ type: "cancelled" } satisfies ExtractionWorkerResponse);
			return;
		}

		// Resample to targetSampleRate (16000 Hz) mono
		self.postMessage({
			type: "progress",
			progress: 60,
			step: "Resampling...",
		} satisfies ExtractionWorkerResponse);

		const resampledLength = Math.max(1, Math.ceil(totalDurationSeconds * targetSampleRate));
		const resampleCtx = new OfflineAudioContext(1, resampledLength, targetSampleRate);

		const resampleSrc = resampleCtx.createBufferSource();
		resampleSrc.buffer = mixedBuffer;
		resampleSrc.connect(resampleCtx.destination);
		resampleSrc.start(0);

		const resampledBuffer = await resampleCtx.startRendering();

		if (cancelled) {
			self.postMessage({ type: "cancelled" } satisfies ExtractionWorkerResponse);
			return;
		}

		self.postMessage({
			type: "progress",
			progress: 90,
			step: "Preparing...",
		} satisfies ExtractionWorkerResponse);

		const samples = resampledBuffer.getChannelData(0).slice();
		self.postMessage({ type: "complete", samples } satisfies ExtractionWorkerResponse, [
			samples.buffer,
		]);
	} catch (err) {
		if (cancelled) {
			self.postMessage({ type: "cancelled" } satisfies ExtractionWorkerResponse);
			return;
		}
		self.postMessage({
			type: "error",
			error: err instanceof Error ? err.message : "Audio extraction failed",
		} satisfies ExtractionWorkerResponse);
	}
};

async function decodeClipAudio({
	file,
	assetType,
	mixCtx,
}: {
	file: File;
	assetType: "audio" | "video";
	mixCtx: OfflineAudioContext;
}): Promise<AudioBuffer | null> {
	try {
		if (assetType === "audio") {
			const arrayBuffer = await file.arrayBuffer();
			return await mixCtx.decodeAudioData(arrayBuffer);
		}

		// Video: extract audio track via mediabunny
		const input = new Input({
			source: new BlobSource(file),
			formats: ALL_FORMATS,
		});

		try {
			const audioTrack = await input.getPrimaryAudioTrack();
			if (!audioTrack) return null;

			const sink = new AudioBufferSink(audioTrack);
			const chunks: AudioBuffer[] = [];
			let totalSamples = 0;

			for await (const { buffer } of sink.buffers(0)) {
				chunks.push(buffer);
				totalSamples += buffer.length;
			}

			if (chunks.length === 0) return null;

			const nativeSampleRate = chunks[0].sampleRate;
			const numChannels = Math.min(2, chunks[0].numberOfChannels);

			// Assemble all chunks
			const nativeChannels = Array.from(
				{ length: numChannels },
				() => new Float32Array(totalSamples),
			);
			let offset = 0;
			for (const chunk of chunks) {
				for (let ch = 0; ch < numChannels; ch++) {
					const src = chunk.getChannelData(Math.min(ch, chunk.numberOfChannels - 1));
					nativeChannels[ch].set(src, offset);
				}
				offset += chunk.length;
			}

			// Resample to MIX_SAMPLE_RATE (44100 Hz)
			const outputSamples = Math.max(
				1,
				Math.ceil(totalSamples * (MIX_SAMPLE_RATE / nativeSampleRate)),
			);
			const resampleCtx = new OfflineAudioContext(numChannels, outputSamples, MIX_SAMPLE_RATE);

			const nativeBuffer = new AudioBuffer({
				numberOfChannels: numChannels,
				length: totalSamples,
				sampleRate: nativeSampleRate,
			});
			for (let ch = 0; ch < numChannels; ch++) {
				nativeBuffer.copyToChannel(nativeChannels[ch], ch);
			}

			const srcNode = resampleCtx.createBufferSource();
			srcNode.buffer = nativeBuffer;
			srcNode.connect(resampleCtx.destination);
			srcNode.start(0);

			return await resampleCtx.startRendering();
		} finally {
			input.dispose();
		}
	} catch (err) {
		console.warn("[audio-extraction] Failed to decode clip:", err);
		return null;
	}
}
