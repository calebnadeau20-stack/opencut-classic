import type { FillerWord } from "./types";

// "like" and "you know" are off by default — they're usually real words in context.
export const DEFAULT_FILLER_WORDS: FillerWord[] = [
	{ word: "um", enabled: true },
	{ word: "uh", enabled: true },
	{ word: "er", enabled: true },
	{ word: "hmm", enabled: true },
	{ word: "like", enabled: false },
	{ word: "you know", enabled: false },
];
