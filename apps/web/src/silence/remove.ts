import { Command } from "@/commands/base-command";
import type { SceneTracks, TimelineTrack } from "@/timeline/types";
import { EditorCore } from "@/core";
import { isRetimableElement } from "@/timeline";
import { getSourceSpanAtClipTime } from "@/retime";
import {
	addMediaTime,
	subMediaTime,
	roundMediaTime,
	mediaTimeFromSeconds,
	type MediaTime,
} from "@/wasm";
import { generateUUID } from "@/utils/id";
import type { ProposedCut } from "./types";

/**
 * Removes a set of silence intervals from every track simultaneously so video
 * and audio stay in sync.  The whole operation is one undo step (Cmd+Z).
 */
export class RemoveSilencesCommand extends Command {
	private savedState: SceneTracks | null = null;

	constructor(private readonly cuts: ProposedCut[]) {
		super();
	}

	execute(): undefined {
		const editor = EditorCore.getInstance();
		this.savedState = editor.scenes.getActiveScene().tracks;

		// Convert to MediaTime and sort right-to-left so earlier cuts aren't
		// shifted by later ones before we process them.
		const intervals = this.cuts
			.filter((c) => c.enabled)
			.map((c) => ({
				start: mediaTimeFromSeconds({ seconds: c.startSeconds }),
				end: mediaTimeFromSeconds({ seconds: c.endSeconds }),
			}))
			.sort((a, b) => b.start - a.start);

		let tracks = this.savedState;
		for (const { start, end } of intervals) {
			tracks = removeSilenceFromTracks({ tracks, start, end });
		}

		editor.timeline.updateTracks(tracks);
		return undefined;
	}

	undo(): void {
		if (this.savedState) {
			EditorCore.getInstance().timeline.updateTracks(this.savedState);
		}
	}
}

function removeSilenceFromTracks({
	tracks,
	start,
	end,
}: {
	tracks: SceneTracks;
	start: MediaTime;
	end: MediaTime;
}): SceneTracks {
	return {
		main: processTrack({ track: tracks.main, start, end }),
		overlay: tracks.overlay.map((t) => processTrack({ track: t, start, end })),
		audio: tracks.audio.map((t) => processTrack({ track: t, start, end })),
	};
}

function processTrack<TTrack extends TimelineTrack>({
	track,
	start,
	end,
}: {
	track: TTrack;
	start: MediaTime;
	end: MediaTime;
}): TTrack {
	const silenceDuration = subMediaTime({ a: end, b: start });
	const nextElements: TTrack["elements"][number][] = [];

	for (const element of track.elements) {
		const elemStart = element.startTime;
		const elemEnd = addMediaTime({ a: element.startTime, b: element.duration });
		const retimeRef = isRetimableElement(element) ? element.retime : undefined;

		if (elemEnd <= start) {
			// Entirely before the silence — untouched
			nextElements.push(element);
		} else if (elemStart >= end) {
			// Entirely after the silence — ripple left
			nextElements.push({
				...element,
				startTime: subMediaTime({ a: elemStart, b: silenceDuration }),
			} as TTrack["elements"][number]);
		} else if (elemStart >= start && elemEnd <= end) {
			// Fully inside the silence — delete (omit)
		} else if (elemStart < start && elemEnd > end) {
			// Clip contains the full silence — split into left + right pieces
			const leftDuration = subMediaTime({ a: start, b: elemStart });
			const rightDuration = subMediaTime({ a: elemEnd, b: end });
			const leftSourceSpan = roundMediaTime({
				time: getSourceSpanAtClipTime({ clipTime: leftDuration, retime: retimeRef }),
			});
			const totalSourceSpan = roundMediaTime({
				time: getSourceSpanAtClipTime({ clipTime: element.duration, retime: retimeRef }),
			});
			const silenceSourceSpan = roundMediaTime({
				time: getSourceSpanAtClipTime({ clipTime: silenceDuration, retime: retimeRef }),
			});
			const rightSourceSpan = subMediaTime({
				a: subMediaTime({ a: totalSourceSpan, b: leftSourceSpan }),
				b: silenceSourceSpan,
			});

			// Left piece: trim off everything from `start` onward in source
			nextElements.push({
				...element,
				duration: leftDuration,
				trimEnd: addMediaTime({
					a: element.trimEnd,
					b: addMediaTime({ a: silenceSourceSpan, b: rightSourceSpan }),
				}),
			} as TTrack["elements"][number]);

			// Right piece: skip over left visible + silence in source, starts at `start`
			// (the gap has been closed by the ripple)
			nextElements.push({
				...element,
				id: generateUUID(),
				startTime: start,
				duration: rightDuration,
				trimStart: addMediaTime({
					a: element.trimStart,
					b: addMediaTime({ a: leftSourceSpan, b: silenceSourceSpan }),
				}),
				trimEnd: element.trimEnd,
			} as TTrack["elements"][number]);
		} else if (elemStart < start) {
			// Silence overlaps the tail of the clip — trim the tail
			const newDuration = subMediaTime({ a: start, b: elemStart });
			const removedDuration = subMediaTime({ a: element.duration, b: newDuration });
			const removedSourceSpan = roundMediaTime({
				time: getSourceSpanAtClipTime({ clipTime: removedDuration, retime: retimeRef }),
			});
			nextElements.push({
				...element,
				duration: newDuration,
				trimEnd: addMediaTime({ a: element.trimEnd, b: removedSourceSpan }),
			} as TTrack["elements"][number]);
		} else {
			// Silence overlaps the head of the clip (elemStart is within [start, end))
			// Remove the overlap and ripple — net result: clip starts at `start`
			const overlapDuration = subMediaTime({ a: end, b: elemStart });
			const overlapSourceSpan = roundMediaTime({
				time: getSourceSpanAtClipTime({ clipTime: overlapDuration, retime: retimeRef }),
			});
			nextElements.push({
				...element,
				startTime: start,
				duration: subMediaTime({ a: elemEnd, b: end }),
				trimStart: addMediaTime({ a: element.trimStart, b: overlapSourceSpan }),
			} as TTrack["elements"][number]);
		}
	}

	return { ...track, elements: nextElements } as TTrack;
}
