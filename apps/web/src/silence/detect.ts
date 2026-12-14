import type { TranscriptionSegment } from "@/transcription/types";
import type { ProposedCut } from "./types";

export const DEFAULT_SILENCE_THRESHOLD_SECONDS = 0.5;
export const DEFAULT_SILENCE_PADDING_SECONDS = 0.1;

export function detectSilences({
	segments,
	thresholdSeconds = DEFAULT_SILENCE_THRESHOLD_SECONDS,
	paddingSeconds = DEFAULT_SILENCE_PADDING_SECONDS,
}: {
	segments: TranscriptionSegment[];
	thresholdSeconds?: number;
	paddingSeconds?: number;
}): ProposedCut[] {
	if (segments.length < 2) return [];

	const cuts: ProposedCut[] = [];

	for (let i = 0; i < segments.length - 1; i++) {
		const gapStart = segments[i].end;
		const gapEnd = segments[i + 1].start;
		const gapDuration = gapEnd - gapStart;

		if (gapDuration < thresholdSeconds) continue;

		// Pad inward so we don't clip the words on either side
		const cutStart = gapStart + paddingSeconds;
		const cutEnd = gapEnd - paddingSeconds;

		if (cutEnd <= cutStart) continue;

		cuts.push({
			id: `silence-${i}`,
			startSeconds: cutStart,
			endSeconds: cutEnd,
			reason: `Silence (${gapDuration.toFixed(1)}s)`,
			enabled: true,
		});
	}

	return cuts;
}
