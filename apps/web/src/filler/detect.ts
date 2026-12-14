import type { TranscriptionSegment } from "@/transcription/types";
import { DEFAULT_SILENCE_PADDING_SECONDS } from "@/silence/detect";
import type { FillerWord } from "./types";
import type { ProposedCut } from "@/silence/types";

function normalizeWord(text: string): string {
	return text.trim().toLowerCase().replace(/[.,!?;:'"()\[\]]/g, "");
}

export function detectFillerWords({
	segments,
	fillerWords,
	paddingSeconds = DEFAULT_SILENCE_PADDING_SECONDS,
}: {
	segments: TranscriptionSegment[];
	fillerWords: FillerWord[];
	paddingSeconds?: number;
}): ProposedCut[] {
	const oneWordFillers = new Set(
		fillerWords
			.filter((f) => f.enabled && !f.word.includes(" "))
			.map((f) => f.word.toLowerCase()),
	);
	const twoWordFillers = new Set(
		fillerWords
			.filter((f) => f.enabled && f.word.includes(" "))
			.map((f) => f.word.toLowerCase()),
	);

	if (oneWordFillers.size === 0 && twoWordFillers.size === 0) return [];

	const rawCuts: ProposedCut[] = [];

	for (let i = 0; i < segments.length; i++) {
		const word = normalizeWord(segments[i].text);

		// Check two-word phrase first (uses this segment + the next)
		if (twoWordFillers.size > 0 && i < segments.length - 1) {
			const phrase = `${word} ${normalizeWord(segments[i + 1].text)}`;
			if (twoWordFillers.has(phrase)) {
				rawCuts.push({
					id: `filler-${rawCuts.length}`,
					// Extend outward by padding so breath/lead-in sounds are removed too
					startSeconds: Math.max(0, segments[i].start - paddingSeconds),
					endSeconds: segments[i + 1].end + paddingSeconds,
					reason: `Filler: "${phrase}"`,
					enabled: true,
				});
				i++; // skip the second word of the phrase
				continue;
			}
		}

		if (oneWordFillers.has(word)) {
			rawCuts.push({
				id: `filler-${rawCuts.length}`,
				startSeconds: Math.max(0, segments[i].start - paddingSeconds),
				endSeconds: segments[i].end + paddingSeconds,
				reason: `Filler: "${segments[i].text.trim()}"`,
				enabled: true,
			});
		}
	}

	return mergeAdjacentCuts(rawCuts);
}

// Merge cuts that overlap or are within 0.05s of each other so back-to-back
// fillers ("um uh") become a single clean cut.
function mergeAdjacentCuts(cuts: ProposedCut[]): ProposedCut[] {
	if (cuts.length <= 1) return cuts;

	const sorted = [...cuts].sort((a, b) => a.startSeconds - b.startSeconds);
	const merged: ProposedCut[] = [{ ...sorted[0] }];

	for (let i = 1; i < sorted.length; i++) {
		const last = merged[merged.length - 1];
		const cur = sorted[i];
		if (cur.startSeconds <= last.endSeconds + 0.05) {
			last.endSeconds = Math.max(last.endSeconds, cur.endSeconds);
			if (last.reason !== cur.reason) {
				last.reason = `${last.reason} + ${cur.reason.replace("Filler: ", "")}`;
			}
		} else {
			merged.push({ ...cur });
		}
	}

	return merged;
}
