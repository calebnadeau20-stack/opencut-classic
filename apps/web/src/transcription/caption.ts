import type { TranscriptionSegment, CaptionChunk } from "@/transcription/types";
import {
	DEFAULT_WORDS_PER_CAPTION,
	MIN_CAPTION_DURATION_SECONDS,
} from "@/transcription/caption-defaults";

export function buildCaptionChunks({
	segments,
	wordsPerChunk = DEFAULT_WORDS_PER_CAPTION,
	minDuration = MIN_CAPTION_DURATION_SECONDS,
}: {
	segments: TranscriptionSegment[];
	wordsPerChunk?: number;
	minDuration?: number;
}): CaptionChunk[] {
	// Each segment is now a single word with a precise timestamp.
	// Group them into caption chunks of wordsPerChunk words each.
	const words = segments.filter((s) => s.text.trim().length > 0);
	const captions: CaptionChunk[] = [];

	for (let i = 0; i < words.length; i += wordsPerChunk) {
		const group = words.slice(i, i + wordsPerChunk);
		const text = group.map((w) => w.text.trim()).join(" ");
		const startTime = group[0].start;
		const endTime = group[group.length - 1].end;
		const duration = Math.max(minDuration, endTime - startTime);
		captions.push({ text, startTime, duration });
	}

	return captions;
}
