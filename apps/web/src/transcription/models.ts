import type {
	TranscriptionModel,
	TranscriptionModelId,
	CleanAudioModel,
	CleanAudioModelId,
} from "./types";

export const TRANSCRIPTION_MODELS: TranscriptionModel[] = [
	{
		id: "whisper-tiny",
		name: "Tiny",
		huggingFaceId: "onnx-community/whisper-tiny",
		description: "Fastest, lower accuracy",
	},
	{
		id: "whisper-small",
		name: "Small",
		huggingFaceId: "onnx-community/whisper-small",
		description: "Good balance of speed and accuracy",
	},
	{
		id: "whisper-medium",
		name: "Medium",
		huggingFaceId: "onnx-community/whisper-medium",
		description: "Higher accuracy, slower",
	},
	{
		id: "whisper-large-v3-turbo",
		name: "Large v3 Turbo",
		huggingFaceId: "onnx-community/whisper-large-v3-turbo",
		description: "Best accuracy, requires WebGPU for good performance",
	},
];

export const DEFAULT_TRANSCRIPTION_MODEL: TranscriptionModelId =
	"whisper-small";

// _timestamped models are exported with output_attentions=True, required for
// word-level timestamps (return_timestamps: "word") in Clean Audio.
export const CLEAN_AUDIO_TRANSCRIPTION_MODELS: CleanAudioModel[] = [
	{
		id: "whisper-tiny-timestamped",
		name: "Tiny",
		huggingFaceId: "onnx-community/whisper-tiny_timestamped",
		description: "Fastest, lower accuracy",
	},
	{
		id: "whisper-base-timestamped",
		name: "Base",
		huggingFaceId: "onnx-community/whisper-base_timestamped",
		description: "Good balance of speed and accuracy",
	},
	{
		id: "whisper-small-timestamped",
		name: "Small",
		huggingFaceId: "onnx-community/whisper-small_timestamped",
		description: "Higher accuracy, slower",
	},
	{
		id: "whisper-large-v3-turbo-timestamped",
		name: "Large v3 Turbo",
		huggingFaceId: "onnx-community/whisper-large-v3-turbo_timestamped",
		description: "Best accuracy, requires WebGPU for good performance",
	},
];

export const DEFAULT_CLEAN_AUDIO_MODEL: CleanAudioModelId =
	"whisper-base-timestamped";
