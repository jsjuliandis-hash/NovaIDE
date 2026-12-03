/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  NVIDIA (build.nvidia.com) in "Add Models": the NVIDIA API catalog is OpenAI compatible
 *  (integrate.api.nvidia.com/v1) and gives a free API key. Its model list has only ids, so the chat
 *  models are told apart by name (embedding, reranking, safety, speech and image models are left out)
 *  and the limits are conservative defaults.
 *  @see https://docs.api.nvidia.com/nim/reference/llm-apis
 *-------------------------------------------------------------------------------------------*/
import { IConfigurationService } from '../../../platform/configuration/common/configurationService';
import { ILogService } from '../../../platform/log/common/logService';
import { IFetcherService } from '../../../platform/networking/common/fetcherService';
import { IExperimentationService } from '../../../platform/telemetry/common/nullExperimentationService';
import { IInstantiationService } from '../../../util/vs/platform/instantiation/common/instantiation';
import { BYOKKnownModels, BYOKModelCapabilities } from '../common/byokProvider';
import { AbstractOpenAICompatibleLMProvider } from './abstractLanguageModelChatProvider';
import { IBYOKStorageService } from './byokStorageService';

/** Catalog entries that are not chat models and would only clutter the picker. */
const novaNvidiaNonChat = /embed|rerank|guard|safety|reward|deplot|fuyu|paligemma|clip|parse|retriev|riva|tts|asr|translate|whisper|diffusion|stable-|flux|sdxl|cosmos|segment|ocr|pii|topic|detector|sparsedrive|streampetr|studiovoice|usdcode|usdvalidate/i;
/** Models that also read images. */
const novaNvidiaVision = /vision|[-_]vl\b|[-_]vl[-_]|llava|vila|neva|kosmos|multimodal|omni/i;

/** Capabilities of a model of the NVIDIA catalog, or `undefined` when it is not a chat model. */
export function novaNvidiaModelCapabilities(id: string): BYOKModelCapabilities | undefined {
	if (novaNvidiaNonChat.test(id)) {
		return undefined;
	}
	const [vendor, name = vendor] = id.split('/');
	return {
		name: `${name} (${vendor})`,
		toolCalling: true,
		vision: novaNvidiaVision.test(id),
		maxInputTokens: 120_000,
		maxOutputTokens: 8_192,
	};
}

export class NvidiaBYOKLMProvider extends AbstractOpenAICompatibleLMProvider {

	public static readonly providerName = 'NVIDIA';
	public static readonly providerId = 'nvidia';

	constructor(
		knownModels: BYOKKnownModels,
		byokStorageService: IBYOKStorageService,
		@IFetcherService fetcherService: IFetcherService,
		@ILogService logService: ILogService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IConfigurationService configurationService: IConfigurationService,
		@IExperimentationService expService: IExperimentationService
	) {
		super(
			NvidiaBYOKLMProvider.providerId,
			NvidiaBYOKLMProvider.providerName,
			knownModels,
			byokStorageService,
			fetcherService,
			logService,
			instantiationService,
			configurationService,
			expService
		);
	}

	protected getModelsBaseUrl(): string | undefined {
		return 'https://integrate.api.nvidia.com/v1';
	}

	protected override resolveModelCapabilities(modelData: unknown): BYOKModelCapabilities | undefined {
		const id = (modelData as { id?: unknown }).id;
		return typeof id === 'string' ? novaNvidiaModelCapabilities(id) : undefined;
	}
}
