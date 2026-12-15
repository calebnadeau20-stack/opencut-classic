import {
	pipeline,
	type AutomaticSpeechRecognitionPipeline,
	type AutomaticSpeechRecognitionOutput,
} from "@huggingface/transformers";
import type { TranscriptionSegment } from "@/transcription/types";
import {
	DEFAULT_CHUNK_LENGTH_SECONDS,
	DEFAULT_STRIDE_SECONDS,
} from "@/transcription/audio";

export type CleanAudioWorkerMessage =
	| { type: "init"; modelId: string }
	| { type: "transcribe"; audio: Float32Array; language: string }
	| { type: "cancel" };

export type CleanAudioWorkerResponse =
	| { type: "init-progress"; progress: number }
	| { type: "init-complete" }
	| { type: "init-error"; error: string }
	| { type: "transcribe-progress"; progress: number }
	| {
			type: "transcribe-complete";
			text: string;
			segments: TranscriptionSegment[];
	  }
	| { type: "transcribe-error"; error: string }
	| { type: "cancelled" };

let transcriber: AutomaticSpeechRecognitionPipeline | null = null;
let cancelled = false;
let lastReportedProgress = -1;
let currentDevice: "auto" | "wasm" = "auto";
let currentModelId: string | null = null;
const fileBytes = new Map<string, { loaded: number; total: number }>();

self.onmessage = async (event: MessageEvent<CleanAudioWorkerMessage>) => {
	const message = event.data;

	switch (message.type) {
		case "init":
			await handleInit({ modelId: message.modelId });
			break;
		case "transcribe":
			await handleTranscribe({
				audio: message.audio,
				language: message.language,
			});
			break;
		case "cancel":
			cancelled = true;
			self.postMessage({ type: "cancelled" } satisfies CleanAudioWorkerResponse);
			break;
	}
};

function makeProgressCallback() {
	return (progressInfo: {
		status?: string;
		file?: string;
		loaded?: number;
		total?: number;
	}) => {
		const file = progressInfo.file;
		if (!file) return;

		const loaded = progressInfo.loaded ?? 0;
		const total = progressInfo.total ?? 0;

		if (progressInfo.status === "progress" && total > 0) {
			fileBytes.set(file, { loaded, total });
		} else if (progressInfo.status === "done") {
			const existing = fileBytes.get(file);
			if (existing) {
				fileBytes.set(file, { loaded: existing.total, total: existing.total });
			}
		}

		let totalLoaded = 0;
		let totalSize = 0;
		for (const { loaded: l, total: t } of fileBytes.values()) {
			totalLoaded += l;
			totalSize += t;
		}

		if (totalSize === 0) return;

		const overallProgress = (totalLoaded / totalSize) * 100;
		const roundedProgress = Math.floor(overallProgress);

		if (roundedProgress !== lastReportedProgress) {
			lastReportedProgress = roundedProgress;
			self.postMessage({
				type: "init-progress",
				progress: roundedProgress,
			} satisfies CleanAudioWorkerResponse);
		}
	};
}

async function loadModel({
	modelId,
	device,
}: {
	modelId: string;
	device: "auto" | "wasm";
}): Promise<AutomaticSpeechRecognitionPipeline> {
	lastReportedProgress = -1;
	fileBytes.clear();

	return (await pipeline("automatic-speech-recognition", modelId, {
		dtype: "q4",
		device,
		progress_callback: makeProgressCallback(),
	})) as unknown as AutomaticSpeechRecognitionPipeline;
}

async function handleInit({ modelId }: { modelId: string }) {
	transcriber = null;
	currentModelId = modelId;

	// Try WebGPU (auto) first; fall back to WASM if it fails.
	const devices: Array<"auto" | "wasm"> = ["auto", "wasm"];
	let lastError: unknown = null;

	for (const device of devices) {
		try {
			transcriber = await loadModel({ modelId, device });
			currentDevice = device;
			self.postMessage({ type: "init-complete" } satisfies CleanAudioWorkerResponse);
			return;
		} catch (error) {
			lastError = error;
			transcriber = null;
			if (device === "auto") {
				// Reset progress tracking before WASM retry
				lastReportedProgress = -1;
				fileBytes.clear();
			}
		}
	}

	self.postMessage({
		type: "init-error",
		error:
			lastError instanceof Error
				? lastError.message
				: "Failed to load model",
	} satisfies CleanAudioWorkerResponse);
}

async function doTranscribe({
	audio,
	language,
}: {
	audio: Float32Array;
	language: string;
}): Promise<{ text: string; segments: TranscriptionSegment[] }> {
	if (!transcriber) throw new Error("Model not initialized");

	const rawResult = await transcriber(audio, {
		chunk_length_s: DEFAULT_CHUNK_LENGTH_SECONDS,
		stride_length_s: DEFAULT_STRIDE_SECONDS,
		language: language === "auto" ? undefined : language,
		return_timestamps: "word",
	});

	const result: AutomaticSpeechRecognitionOutput = Array.isArray(rawResult)
		? rawResult[0]
		: rawResult;

	const segments: TranscriptionSegment[] = [];

	if (result.chunks) {
		for (const chunk of result.chunks) {
			if (chunk.timestamp && chunk.timestamp.length >= 2) {
				segments.push({
					text: chunk.text,
					start: chunk.timestamp[0] ?? 0,
					end: chunk.timestamp[1] ?? chunk.timestamp[0] ?? 0,
				});
			}
		}
	}

	return { text: result.text, segments };
}

async function handleTranscribe({
	audio,
	language,
}: {
	audio: Float32Array;
	language: string;
}) {
	if (!transcriber) {
		self.postMessage({
			type: "transcribe-error",
			error: "Model not initialized",
		} satisfies CleanAudioWorkerResponse);
		return;
	}

	cancelled = false;

	try {
		let result: { text: string; segments: TranscriptionSegment[] };

		try {
			result = await doTranscribe({ audio, language });
		} catch (error) {
			// If word timestamps fail (cross-attention error) and we're on WebGPU,
			// re-initialize with WASM and retry.
			const msg = error instanceof Error ? error.message : "";
			const isTimestampError =
				msg.includes("cross attention") ||
				msg.includes("output_attentions");

			if (isTimestampError && currentDevice !== "wasm" && currentModelId) {
				transcriber = await loadModel({
					modelId: currentModelId,
					device: "wasm",
				});
				currentDevice = "wasm";
				result = await doTranscribe({ audio, language });
			} else {
				throw error;
			}
		}

		if (cancelled) return;

		self.postMessage({
			type: "transcribe-complete",
			text: result.text,
			segments: result.segments,
		} satisfies CleanAudioWorkerResponse);
	} catch (error) {
		if (cancelled) return;
		self.postMessage({
			type: "transcribe-error",
			error:
				error instanceof Error ? error.message : "Transcription failed",
		} satisfies CleanAudioWorkerResponse);
	}
}
