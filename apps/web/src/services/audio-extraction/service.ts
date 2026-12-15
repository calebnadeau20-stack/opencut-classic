import { canTrackHaveAudio } from "@/timeline";
import { canElementHaveAudio, hasMediaId } from "@/timeline/element-utils";
import { isElementMuted, resolveEffectiveAudioGain } from "@/timeline/audio-state";
import { doesElementHaveEnabledAudio } from "@/timeline/audio-separation";
import { mediaSupportsAudio } from "@/media/media-utils";
import { TICKS_PER_SECOND } from "@/wasm";
import type { SceneTracks } from "@/timeline";
import type { MediaAsset } from "@/media/types";
import type {
	ClipInput,
	ExtractionWorkerMessage,
	ExtractionWorkerResponse,
} from "./worker";

export type ExtractionProgressCallback = (progress: number, step: string) => void;

class AudioExtractionService {
	private worker: Worker | null = null;

	async extract({
		tracks,
		mediaAssets,
		totalDuration,
		targetSampleRate = 16000,
		onProgress,
	}: {
		tracks: SceneTracks;
		mediaAssets: MediaAsset[];
		totalDuration: number;
		targetSampleRate?: number;
		onProgress?: ExtractionProgressCallback;
	}): Promise<Float32Array> {
		this.terminate();

		const totalDurationSeconds = totalDuration / TICKS_PER_SECOND;
		const clips = await buildClipInputs({ tracks, mediaAssets });

		if (clips.length === 0 || clips.every((c) => c.muted)) {
			throw new Error("no-audio");
		}

		this.worker = new Worker(new URL("./worker.ts", import.meta.url), {
			type: "module",
		});

		return new Promise((resolve, reject) => {
			const worker = this.worker!;

			const handleMessage = (event: MessageEvent<ExtractionWorkerResponse>) => {
				const msg = event.data;
				switch (msg.type) {
					case "progress":
						onProgress?.(msg.progress, msg.step);
						break;
					case "complete":
						worker.removeEventListener("message", handleMessage);
						resolve(msg.samples);
						break;
					case "no-audio":
						worker.removeEventListener("message", handleMessage);
						reject(new Error("no-audio"));
						break;
					case "error":
						worker.removeEventListener("message", handleMessage);
						reject(new Error(msg.error));
						break;
					case "cancelled":
						worker.removeEventListener("message", handleMessage);
						reject(new Error("cancelled"));
						break;
				}
			};

			worker.addEventListener("message", handleMessage);
			worker.onerror = (e) => {
				worker.removeEventListener("message", handleMessage);
				reject(new Error(e.message ?? "Audio extraction worker error"));
			};

			worker.postMessage({
				type: "extract",
				clips,
				totalDurationSeconds,
				targetSampleRate,
			} satisfies ExtractionWorkerMessage);
		});
	}

	cancel() {
		this.worker?.postMessage({ type: "cancel" } satisfies ExtractionWorkerMessage);
	}

	terminate() {
		this.worker?.terminate();
		this.worker = null;
	}
}

async function buildClipInputs({
	tracks,
	mediaAssets,
}: {
	tracks: SceneTracks;
	mediaAssets: MediaAsset[];
}): Promise<ClipInput[]> {
	const allTracks = [...tracks.overlay, tracks.main, ...tracks.audio];
	const mediaMap = new Map(mediaAssets.map((a) => [a.id, a]));
	const clips: ClipInput[] = [];
	const pendingLibrary: Array<Promise<ClipInput | null>> = [];

	for (const track of allTracks) {
		const isTrackMuted = canTrackHaveAudio(track) && track.muted;

		for (const element of track.elements) {
			if (!canElementHaveAudio(element)) continue;

			const mediaAsset = hasMediaId(element) ? (mediaMap.get(element.mediaId) ?? null) : null;
			if (!doesElementHaveEnabledAudio({ element, mediaAsset })) continue;

			const muted = isTrackMuted || isElementMuted({ element });
			const volume = resolveEffectiveAudioGain({
				element,
				trackMuted: isTrackMuted,
				localTime: 0,
			});
			const retimeRate = element.retime?.rate ?? 1;

			if (element.type === "audio" && element.sourceType === "library") {
				// Fetch library audio blob on main thread
				pendingLibrary.push(
					fetchLibraryClip({
						url: element.sourceUrl,
						name: element.name ?? "audio",
						startTimeSeconds: element.startTime / TICKS_PER_SECOND,
						durationSeconds: element.duration / TICKS_PER_SECOND,
						trimStartSeconds: element.trimStart / TICKS_PER_SECOND,
						volume,
						muted,
						retimeRate,
					}),
				);
				continue;
			}

			if (!mediaAsset) continue;

			const { type } = mediaAsset;
			if (type !== "audio" && type !== "video") continue;
			if (type === "video" && !mediaSupportsAudio({ media: mediaAsset })) continue;

			clips.push({
				file: mediaAsset.file,
				assetType: type === "audio" ? "audio" : "video",
				startTimeSeconds: element.startTime / TICKS_PER_SECOND,
				durationSeconds: element.duration / TICKS_PER_SECOND,
				trimStartSeconds: element.trimStart / TICKS_PER_SECOND,
				volume,
				muted,
				retimeRate,
			});
		}
	}

	const resolved = await Promise.all(pendingLibrary);
	for (const clip of resolved) {
		if (clip) clips.push(clip);
	}

	return clips;
}

async function fetchLibraryClip({
	url,
	name,
	startTimeSeconds,
	durationSeconds,
	trimStartSeconds,
	volume,
	muted,
	retimeRate,
}: {
	url: string;
	name: string;
	startTimeSeconds: number;
	durationSeconds: number;
	trimStartSeconds: number;
	volume: number;
	muted: boolean;
	retimeRate: number;
}): Promise<ClipInput | null> {
	try {
		const response = await fetch(url);
		if (!response.ok) return null;
		const blob = await response.blob();
		const file = new File([blob], name, { type: blob.type || "audio/mpeg" });
		return { file, assetType: "audio", startTimeSeconds, durationSeconds, trimStartSeconds, volume, muted, retimeRate };
	} catch {
		return null;
	}
}

export const audioExtractionService = new AudioExtractionService();
