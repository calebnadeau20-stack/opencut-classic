"use client";

import { useReducer, useState, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { PanelView } from "./base-panel";
import {
	Section,
	SectionContent,
	SectionField,
	SectionFields,
	SectionHeader,
	SectionTitle,
} from "@/components/section";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { useEditor } from "@/editor/use-editor";
import { TRANSCRIPTION_DIAGNOSTICS_SCOPE } from "@/transcription/diagnostics";
import { DEFAULT_TRANSCRIPTION_SAMPLE_RATE } from "@/transcription/audio";
import { TRANSCRIPTION_LANGUAGES } from "@/transcription/supported-languages";
import { TRANSCRIPTION_MODELS, DEFAULT_TRANSCRIPTION_MODEL } from "@/transcription/models";
import type { TranscriptionLanguage, TranscriptionModelId, TranscriptionProgress } from "@/transcription/types";
import { transcriptionService } from "@/services/transcription/service";
import { decodeAudioToFloat32 } from "@/media/audio";
import { extractTimelineAudio } from "@/media/mediabunny";
import { detectSilences, DEFAULT_SILENCE_THRESHOLD_SECONDS } from "@/silence/detect";
import { detectFillerWords } from "@/filler/detect";
import { RemoveSilencesCommand } from "@/silence/remove";
import { DEFAULT_FILLER_WORDS } from "@/filler/defaults";
import type { ProposedCut } from "@/silence/types";
import type { FillerWord } from "@/filler/types";

// ── shared state machine ────────────────────────────────────────────────────

type ProcessingState =
	| { status: "idle"; error: string | null }
	| { status: "processing"; step: string };

type ProcessingAction =
	| { type: "start"; step: string }
	| { type: "update_step"; step: string }
	| { type: "succeed" }
	| { type: "fail"; error: string };

/* eslint-disable opencut/prefer-object-params */
function processingReducer(
	state: ProcessingState,
	action: ProcessingAction,
): ProcessingState {
	switch (action.type) {
		case "start":
			return { status: "processing", step: action.step };
		case "update_step":
			return state.status === "processing"
				? { status: "processing", step: action.step }
				: state;
		case "succeed":
			return { status: "idle", error: null };
		case "fail":
			return { status: "idle", error: action.error };
	}
}
/* eslint-enable opencut/prefer-object-params */

function formatSeconds(seconds: number): string {
	const m = Math.floor(seconds / 60);
	const s = (seconds % 60).toFixed(1).padStart(4, "0");
	return `${m}:${s}`;
}

// ── reusable cuts review list ───────────────────────────────────────────────

function ProposedCutsList({
	cuts,
	onToggle,
	onApply,
	onCancel,
}: {
	cuts: ProposedCut[];
	onToggle: (id: string) => void;
	onApply: () => void;
	onCancel: () => void;
}) {
	const enabledCount = cuts.filter((c) => c.enabled).length;
	return (
		<>
			<div className="flex max-h-48 flex-col gap-1 overflow-y-auto rounded-md border p-2">
				{cuts.map((cut) => (
					<label
						key={cut.id}
						className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 hover:bg-muted/50"
					>
						<input
							type="checkbox"
							checked={cut.enabled}
							onChange={() => onToggle(cut.id)}
							className="h-3.5 w-3.5 accent-primary"
						/>
						<span className="flex-1 font-mono text-xs">
							{formatSeconds(cut.startSeconds)} → {formatSeconds(cut.endSeconds)}
						</span>
						<span className="text-muted-foreground text-xs">{cut.reason}</span>
					</label>
				))}
			</div>
			<div className="flex gap-2">
				<Button
					type="button"
					className="flex-1"
					onClick={onApply}
					disabled={enabledCount === 0}
				>
					Apply {enabledCount} cut{enabledCount !== 1 ? "s" : ""}
				</Button>
				<Button type="button" variant="outline" onClick={onCancel}>
					Cancel
				</Button>
			</div>
		</>
	);
}

// ── main component ──────────────────────────────────────────────────────────

export function CleanAudioView() {
	const editor = useEditor();
	const [processing, dispatch] = useReducer(processingReducer, {
		status: "idle",
		error: null,
	});
	const isProcessing = processing.status === "processing";
	const error = processing.status === "idle" ? processing.error : null;

	const activeDiagnostics = useEditor((e) =>
		e.diagnostics.getActive({ scope: TRANSCRIPTION_DIAGNOSTICS_SCOPE }),
	);
	const isDisabled = isProcessing || activeDiagnostics.length > 0;

	// ── shared settings ───────────────────────────────────────────────────
	const [selectedModelId, setSelectedModelId] = useState<TranscriptionModelId>(
		DEFAULT_TRANSCRIPTION_MODEL,
	);
	const [selectedLanguage, setSelectedLanguage] =
		useState<TranscriptionLanguage>("auto");

	// ── silence state ─────────────────────────────────────────────────────
	const [silenceThreshold, setSilenceThreshold] = useState(
		DEFAULT_SILENCE_THRESHOLD_SECONDS,
	);
	const [silenceCuts, setSilenceCuts] = useState<ProposedCut[] | null>(null);

	// ── filler state ──────────────────────────────────────────────────────
	const [fillerWords, setFillerWords] =
		useState<FillerWord[]>(DEFAULT_FILLER_WORDS);
	const [fillerCuts, setFillerCuts] = useState<ProposedCut[] | null>(null);

	// ── shared transcription helper ───────────────────────────────────────
	const handleProgress = useCallback(
		(progress: TranscriptionProgress) => {
			if (progress.status === "loading-model") {
				dispatch({
					type: "update_step",
					step: `Loading model ${Math.round(progress.progress)}%`,
				});
			} else if (progress.status === "transcribing") {
				dispatch({ type: "update_step", step: "Transcribing..." });
			}
		},
		[],
	);

	const runTranscription = useCallback(async () => {
		dispatch({ type: "start", step: "Extracting audio..." });
		const audioBlob = await extractTimelineAudio({
			tracks: editor.scenes.getActiveScene().tracks,
			mediaAssets: editor.media.getAssets(),
			totalDuration: editor.timeline.getTotalDuration(),
		});
		dispatch({ type: "update_step", step: "Preparing audio..." });
		const { samples } = await decodeAudioToFloat32({
			audioBlob,
			sampleRate: DEFAULT_TRANSCRIPTION_SAMPLE_RATE,
		});
		return transcriptionService.transcribe({
			audioData: samples,
			modelId: selectedModelId,
			language: selectedLanguage === "auto" ? undefined : selectedLanguage,
			onProgress: handleProgress,
		});
	}, [editor, selectedModelId, selectedLanguage, handleProgress]);

	// ── silence handlers ──────────────────────────────────────────────────
	const handleDetectSilences = useCallback(async () => {
		try {
			const result = await runTranscription();
			const cuts = detectSilences({
				segments: result.segments,
				thresholdSeconds: silenceThreshold,
			});
			if (cuts.length === 0) {
				dispatch({
					type: "fail",
					error: `No silences longer than ${silenceThreshold}s found.`,
				});
				return;
			}
			dispatch({ type: "succeed" });
			setSilenceCuts(cuts);
		} catch (err) {
			dispatch({
				type: "fail",
				error: err instanceof Error ? err.message : "An unexpected error occurred",
			});
		}
	}, [runTranscription, silenceThreshold]);

	const handleToggleSilenceCut = useCallback((id: string) => {
		setSilenceCuts((prev) =>
			prev ? prev.map((c) => (c.id === id ? { ...c, enabled: !c.enabled } : c)) : prev,
		);
	}, []);

	const handleApplySilenceCuts = useCallback(() => {
		if (!silenceCuts) return;
		editor.command.execute({ command: new RemoveSilencesCommand(silenceCuts) });
		setSilenceCuts(null);
	}, [editor, silenceCuts]);

	// ── filler handlers ───────────────────────────────────────────────────
	const handleDetectFillers = useCallback(async () => {
		try {
			const result = await runTranscription();
			const cuts = detectFillerWords({
				segments: result.segments,
				fillerWords,
			});
			if (cuts.length === 0) {
				dispatch({
					type: "fail",
					error:
						"No filler words found. Try a larger model — Whisper often drops fillers with tiny/small.",
				});
				return;
			}
			dispatch({ type: "succeed" });
			setFillerCuts(cuts);
		} catch (err) {
			dispatch({
				type: "fail",
				error: err instanceof Error ? err.message : "An unexpected error occurred",
			});
		}
	}, [runTranscription, fillerWords]);

	const handleToggleFillerCut = useCallback((id: string) => {
		setFillerCuts((prev) =>
			prev ? prev.map((c) => (c.id === id ? { ...c, enabled: !c.enabled } : c)) : prev,
		);
	}, []);

	const handleApplyFillerCuts = useCallback(() => {
		if (!fillerCuts) return;
		editor.command.execute({ command: new RemoveSilencesCommand(fillerCuts) });
		setFillerCuts(null);
	}, [editor, fillerCuts]);

	const handleToggleFillerWord = useCallback((word: string) => {
		setFillerWords((prev) =>
			prev.map((f) => (f.word === word ? { ...f, enabled: !f.enabled } : f)),
		);
	}, []);

	return (
		<PanelView title="Clean Audio" contentClassName="px-0 flex flex-col h-full overflow-y-auto">
			{/* ── Model & language ── */}
			<Section showTopBorder={false} showBottomBorder={false}>
				<SectionContent className="pt-1">
					<SectionFields>
						<SectionField label="Model">
							<Select
								value={selectedModelId}
								onValueChange={(v) => setSelectedModelId(v as TranscriptionModelId)}
								disabled={isProcessing}
							>
								<SelectTrigger>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{TRANSCRIPTION_MODELS.map((m) => (
										<SelectItem key={m.id} value={m.id}>
											{m.name}
											<span className="text-muted-foreground ml-1.5 text-xs">
												— {m.description}
											</span>
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</SectionField>
						<SectionField label="Language">
							<Select
								value={selectedLanguage}
								onValueChange={(v) => setSelectedLanguage(v as TranscriptionLanguage)}
								disabled={isProcessing}
							>
								<SelectTrigger>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value="auto">Auto detect</SelectItem>
									{TRANSCRIPTION_LANGUAGES.map((lang) => (
										<SelectItem key={lang.code} value={lang.code}>
											{lang.name}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</SectionField>
					</SectionFields>
				</SectionContent>
			</Section>

			{/* ── Remove Silences ── */}
			<Section
				collapsible
				defaultOpen
				sectionKey="clean-audio-silences"
				showTopBorder={true}
				showBottomBorder={false}
			>
				<SectionHeader>
					<SectionTitle>Remove Silences</SectionTitle>
				</SectionHeader>
				<SectionContent className="flex flex-col gap-3 pt-1">
					<SectionFields>
						<SectionField label="Min silence (s)">
							<input
								type="number"
								min={0.1}
								max={10}
								step={0.1}
								value={silenceThreshold}
								onChange={(e) =>
									setSilenceThreshold(parseFloat(e.target.value) || 0.5)
								}
								disabled={isProcessing}
								className="border-input bg-background flex h-8 w-full rounded-md border px-2 text-sm"
							/>
						</SectionField>
					</SectionFields>

					{silenceCuts ? (
						<ProposedCutsList
							cuts={silenceCuts}
							onToggle={handleToggleSilenceCut}
							onApply={handleApplySilenceCuts}
							onCancel={() => setSilenceCuts(null)}
						/>
					) : (
						<Button
							type="button"
							variant="outline"
							className="w-full"
							onClick={() => void handleDetectSilences()}
							disabled={isDisabled}
						>
							{isProcessing && <Spinner className="mr-1" />}
							{isProcessing ? processing.step : "Remove Silences"}
						</Button>
					)}
				</SectionContent>
			</Section>

			{/* ── Remove Fillers ── */}
			<Section
				collapsible
				defaultOpen
				sectionKey="clean-audio-fillers"
				showTopBorder={true}
				showBottomBorder={false}
			>
				<SectionHeader>
					<SectionTitle>Remove Fillers</SectionTitle>
				</SectionHeader>
				<SectionContent className="flex flex-col gap-3 pt-1">
					<div className="flex flex-wrap gap-x-3 gap-y-1.5">
						{fillerWords.map((f) => (
							<label
								key={f.word}
								className="flex cursor-pointer items-center gap-1.5"
							>
								<input
									type="checkbox"
									checked={f.enabled}
									onChange={() => handleToggleFillerWord(f.word)}
									disabled={isProcessing}
									className="h-3.5 w-3.5 accent-primary"
								/>
								<span className="text-sm">"{f.word}"</span>
							</label>
						))}
					</div>
					<p className="text-muted-foreground text-xs">
						Use Medium or Large v3 Turbo for better filler detection — smaller
						models often miss them.
					</p>

					{fillerCuts ? (
						<ProposedCutsList
							cuts={fillerCuts}
							onToggle={handleToggleFillerCut}
							onApply={handleApplyFillerCuts}
							onCancel={() => setFillerCuts(null)}
						/>
					) : (
						<Button
							type="button"
							variant="outline"
							className="w-full"
							onClick={() => void handleDetectFillers()}
							disabled={isDisabled || fillerWords.every((f) => !f.enabled)}
						>
							{isProcessing && <Spinner className="mr-1" />}
							{isProcessing ? processing.step : "Remove Fillers"}
						</Button>
					)}
				</SectionContent>
			</Section>

			{/* ── Error display ── */}
			{error && (
				<div className="mx-3 mt-2 rounded-md border border-destructive/20 bg-destructive/10 p-3">
					<p className="text-destructive text-sm">{error}</p>
				</div>
			)}
		</PanelView>
	);
}
