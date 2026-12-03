/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  Snapshot of the BYOK known models list (https://main.vscode-cdn.net/extensions/copilotChat.json,
 *  taken 2026-12-02). Nova bundles it instead of fetching it at every start, so the extension makes
 *  no network call besides the chosen model. Refresh it by downloading that file again.
 *-------------------------------------------------------------------------------------------*/
import type { BYOKKnownModels } from './byokProvider';

// The server JSON is typed as the original fetch returned it (untyped), hence the cast.
export const novaKnownModels = {
	OpenAI: {
		'gpt-4.1': {
			name: 'GPT-4.1',
			toolCalling: true,
			vision: true,
			maxInputTokens: 1014808,
			maxOutputTokens: 32768
		},
		'gpt-4.1-mini': {
			name: 'GPT-4.1 mini',
			toolCalling: true,
			vision: true,
			maxInputTokens: 1014808,
			maxOutputTokens: 32768
		},
		'gpt-4.1-nano': {
			name: 'GPT-4.1 nano',
			toolCalling: true,
			vision: true,
			maxInputTokens: 1014808,
			maxOutputTokens: 32768
		},
		'gpt-4o-2024-08-06': {
			name: 'GPT-4o (2024-08-06)',
			toolCalling: true,
			vision: true,
			maxInputTokens: 111616,
			maxOutputTokens: 16384
		},
		'gpt-4o-2024-11-20': {
			name: 'GPT-4o (2024-11-20)',
			toolCalling: true,
			vision: true,
			maxInputTokens: 111616,
			maxOutputTokens: 16384
		},
		'o4-mini': {
			name: 'o4-mini',
			toolCalling: true,
			vision: true,
			thinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high'
			],
			maxInputTokens: 1014808,
			maxOutputTokens: 32768
		},
		o3: {
			name: 'o3',
			toolCalling: true,
			vision: true,
			thinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high'
			],
			maxInputTokens: 1014808,
			maxOutputTokens: 32768
		},
		'gpt-5': {
			name: 'GPT-5',
			toolCalling: true,
			vision: true,
			thinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high'
			],
			maxInputTokens: 300000,
			maxOutputTokens: 100000
		},
		'gpt-5-mini': {
			name: 'GPT-5 Mini',
			toolCalling: true,
			vision: true,
			thinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high'
			],
			maxInputTokens: 300000,
			maxOutputTokens: 100000
		},
		'gpt-5-nano': {
			name: 'GPT-5 Nano',
			toolCalling: true,
			vision: true,
			thinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high'
			],
			maxInputTokens: 300000,
			maxOutputTokens: 100000
		},
		'gpt-5.2': {
			name: 'GPT-5.2',
			toolCalling: true,
			vision: true,
			thinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high',
				'xhigh'
			],
			maxInputTokens: 300000,
			maxOutputTokens: 100000
		},
		'gpt-5.2-codex': {
			name: 'GPT-5.2 Codex',
			toolCalling: true,
			vision: true,
			thinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high',
				'xhigh'
			],
			maxInputTokens: 300000,
			maxOutputTokens: 100000
		},
		'gpt-5.3-codex': {
			name: 'GPT-5.3 Codex',
			toolCalling: true,
			vision: true,
			thinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high',
				'xhigh'
			],
			maxInputTokens: 300000,
			maxOutputTokens: 100000
		},
		'gpt-5.4': {
			name: 'GPT-5.4',
			toolCalling: true,
			vision: true,
			thinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high',
				'xhigh'
			],
			maxInputTokens: 300000,
			maxOutputTokens: 100000
		},
		'gpt-5.4-mini': {
			name: 'GPT-5.4 Mini',
			toolCalling: true,
			vision: true,
			thinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high',
				'xhigh'
			],
			maxInputTokens: 300000,
			maxOutputTokens: 100000
		},
		'gpt-5.5': {
			name: 'GPT-5.5',
			toolCalling: true,
			vision: true,
			thinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high',
				'xhigh'
			],
			maxInputTokens: 787500,
			maxOutputTokens: 100000
		},
		'gpt-5.6-sol': {
			name: 'GPT-5.6 Sol',
			toolCalling: true,
			vision: true,
			thinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high',
				'xhigh',
				'max'
			],
			maxInputTokens: 1050000,
			maxOutputTokens: 128000
		},
		'gpt-5.6-luna': {
			name: 'GPT-5.6 Luna',
			toolCalling: true,
			vision: true,
			thinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high',
				'xhigh',
				'max'
			],
			maxInputTokens: 1050000,
			maxOutputTokens: 128000
		},
		'gpt-5.6-terra': {
			name: 'GPT-5.6 Terra',
			toolCalling: true,
			vision: true,
			thinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high',
				'xhigh',
				'max'
			],
			maxInputTokens: 1050000,
			maxOutputTokens: 128000
		},
		'gpt-6-astra': {
			name: 'GPT-6 Astra',
			toolCalling: true,
			vision: true,
			thinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high',
				'xhigh',
				'max'
			],
			maxInputTokens: 922000,
			maxOutputTokens: 128000
		},
		'gpt-6-luna': {
			name: 'GPT-6 Luna',
			toolCalling: true,
			vision: true,
			thinking: true,
			supportedEndpoints: [
				'/responses'
			],
			supportsReasoningEffort: [
				'none',
				'low',
				'medium',
				'high',
				'xhigh',
				'max'
			],
			defaultReasoningEffort: 'medium',
			maxInputTokens: 922000,
			maxOutputTokens: 128000
		},
		'gpt-6.1-sol': {
			name: 'GPT-6.1 Sol',
			toolCalling: true,
			vision: true,
			thinking: true,
			supportedEndpoints: [
				'/responses'
			],
			supportsReasoningEffort: [
				'low',
				'medium',
				'high',
				'xhigh',
				'max'
			],
			defaultReasoningEffort: 'medium',
			maxInputTokens: 922000,
			maxOutputTokens: 128000
		},
		'gpt-6.1-terra': {
			name: 'GPT-6.1 Terra',
			toolCalling: true,
			vision: true,
			thinking: true,
			supportedEndpoints: [
				'/responses'
			],
			supportsReasoningEffort: [
				'none',
				'low',
				'medium',
				'high',
				'xhigh',
				'max'
			],
			defaultReasoningEffort: 'medium',
			maxInputTokens: 922000,
			maxOutputTokens: 128000
		},
		'gpt-6.2-astra': {
			name: 'GPT-6.2 Astra',
			toolCalling: true,
			vision: true,
			thinking: true,
			supportedEndpoints: [
				'/responses'
			],
			maxInputTokens: 922000,
			maxOutputTokens: 128000
		},
		'gpt-6.2-sol': {
			name: 'GPT-6.2 Sol',
			toolCalling: true,
			vision: true,
			thinking: true,
			supportedEndpoints: [
				'/responses'
			],
			maxInputTokens: 922000,
			maxOutputTokens: 128000
		}
	},
	Anthropic: {
		'claude-fable-5-2': {
			name: 'Claude Fable 5.2',
			vision: true,
			toolCalling: true,
			maxInputTokens: 872000,
			maxOutputTokens: 128000,
			thinking: true,
			adaptiveThinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high',
				'xhigh',
				'max'
			],
			defaultReasoningEffort: 'high'
		},
		'claude-fable-5': {
			name: 'Claude Fable 5',
			vision: true,
			toolCalling: true,
			maxInputTokens: 1000000,
			maxOutputTokens: 128000,
			thinking: true,
			adaptiveThinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high',
				'xhigh',
				'max'
			]
		},
		'claude-opus-5-5': {
			name: 'Claude Opus 5.5',
			vision: true,
			toolCalling: true,
			maxInputTokens: 872000,
			maxOutputTokens: 128000,
			thinking: true,
			adaptiveThinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high',
				'xhigh',
				'max'
			],
			defaultReasoningEffort: 'medium'
		},
		'claude-opus-5': {
			name: 'Claude Opus 5',
			vision: true,
			toolCalling: true,
			maxInputTokens: 1000000,
			maxOutputTokens: 128000,
			thinking: true,
			adaptiveThinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high',
				'xhigh',
				'max'
			]
		},
		'claude-opus-4-8': {
			name: 'Claude Opus 4.8',
			vision: true,
			toolCalling: true,
			maxInputTokens: 1000000,
			maxOutputTokens: 128000,
			thinking: true,
			adaptiveThinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high',
				'xhigh',
				'max'
			]
		},
		'claude-opus-4-7': {
			name: 'Claude Opus 4.7',
			vision: true,
			toolCalling: true,
			thinking: true,
			adaptiveThinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high',
				'xhigh',
				'max'
			],
			maxInputTokens: 872000,
			maxOutputTokens: 128000
		},
		'claude-opus-4-6': {
			name: 'Claude Opus 4.6',
			vision: true,
			toolCalling: true,
			thinking: true,
			adaptiveThinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high',
				'max'
			],
			maxInputTokens: 872000,
			maxOutputTokens: 128000
		},
		'claude-sonnet-4-6': {
			name: 'Claude Sonnet 4.6',
			vision: true,
			toolCalling: true,
			thinking: true,
			adaptiveThinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high',
				'max'
			],
			maxInputTokens: 936000,
			maxOutputTokens: 64000
		},
		'claude-sonnet-5-5': {
			name: 'Claude Sonnet 5.5',
			vision: true,
			toolCalling: true,
			thinking: true,
			adaptiveThinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high',
				'xhigh',
				'max'
			],
			defaultReasoningEffort: 'high',
			maxInputTokens: 872000,
			maxOutputTokens: 128000
		},
		'claude-sonnet-5': {
			name: 'Claude Sonnet 5',
			vision: true,
			toolCalling: true,
			thinking: true,
			adaptiveThinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high',
				'xhigh',
				'max'
			],
			maxInputTokens: 936000,
			maxOutputTokens: 64000
		},
		'claude-opus-4-5-20251101': {
			name: 'Claude Opus 4.5',
			vision: true,
			toolCalling: true,
			thinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high'
			],
			maxInputTokens: 130000,
			maxOutputTokens: 49152
		},
		'claude-opus-4-20250514': {
			name: 'Claude Opus 4',
			vision: true,
			toolCalling: true,
			thinking: true,
			maxInputTokens: 111616,
			maxOutputTokens: 16384
		},
		'claude-sonnet-4-20250514': {
			name: 'Claude Sonnet 4',
			vision: true,
			toolCalling: true,
			thinking: true,
			maxInputTokens: 111616,
			maxOutputTokens: 16384
		},
		'claude-haiku-5-5': {
			name: 'Claude Haiku 5.5',
			vision: true,
			toolCalling: true,
			thinking: true,
			adaptiveThinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high',
				'xhigh',
				'max'
			],
			defaultReasoningEffort: 'medium',
			maxInputTokens: 872000,
			maxOutputTokens: 128000
		},
		'claude-haiku-4-5-20251001': {
			name: 'Claude Haiku 4.5',
			vision: true,
			toolCalling: true,
			thinking: true,
			maxInputTokens: 130000,
			maxOutputTokens: 49152
		},
		'claude-sonnet-4-5-20250929': {
			name: 'Claude Sonnet 4.5',
			vision: true,
			toolCalling: true,
			thinking: true,
			maxInputTokens: 130000,
			maxOutputTokens: 49152
		}
	},
	Gemini: {
		'models/gemini-2.5-pro': {
			name: 'Gemini 2.5 Pro',
			vision: true,
			toolCalling: true,
			thinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high'
			],
			maxInputTokens: 819600,
			maxOutputTokens: 65536
		},
		'models/gemini-2.5-flash': {
			name: 'Gemini 2.5 Flash',
			vision: true,
			toolCalling: true,
			thinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high'
			],
			maxInputTokens: 819600,
			maxOutputTokens: 65536
		},
		'models/gemini-2.5-flash-lite': {
			name: 'Gemini 2.5 Flash Lite',
			vision: true,
			toolCalling: true,
			thinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high'
			],
			maxInputTokens: 1048576,
			maxOutputTokens: 65536
		},
		'models/gemini-3-pro-preview': {
			name: 'Gemini 3 Pro Preview',
			vision: true,
			toolCalling: true,
			thinking: true,
			supportsReasoningEffort: [
				'low',
				'high'
			],
			defaultReasoningEffort: 'high',
			maxInputTokens: 1048576,
			maxOutputTokens: 65536
		},
		'models/gemini-3-flash-preview': {
			name: 'Gemini 3 Flash Preview',
			vision: true,
			toolCalling: true,
			thinking: true,
			supportsReasoningEffort: [
				'minimal',
				'low',
				'medium',
				'high'
			],
			defaultReasoningEffort: 'high',
			maxInputTokens: 1048576,
			maxOutputTokens: 65536
		},
		'models/gemini-3.1-pro-preview': {
			name: 'Gemini 3.1 Pro Preview',
			vision: true,
			toolCalling: true,
			thinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high'
			],
			defaultReasoningEffort: 'high',
			maxInputTokens: 1048576,
			maxOutputTokens: 65536
		},
		'models/gemini-3.1-flash-lite': {
			name: 'Gemini 3.1 Flash Lite',
			vision: true,
			toolCalling: true,
			maxInputTokens: 1048576,
			maxOutputTokens: 65536
		},
		'models/gemini-3.5-flash': {
			name: 'Gemini 3.5 Flash',
			vision: true,
			toolCalling: true,
			thinking: true,
			supportsReasoningEffort: [
				'minimal',
				'low',
				'medium',
				'high'
			],
			defaultReasoningEffort: 'medium',
			maxInputTokens: 1048576,
			maxOutputTokens: 65536
		},
		'models/gemini-3.5-flash-lite': {
			name: 'Gemini 3.5 Flash Lite',
			vision: true,
			toolCalling: true,
			thinking: true,
			supportsReasoningEffort: [
				'minimal',
				'low',
				'medium',
				'high'
			],
			defaultReasoningEffort: 'minimal',
			maxInputTokens: 1048576,
			maxOutputTokens: 65536
		},
		'models/gemini-3.6-flash': {
			name: 'Gemini 3.6 Flash',
			vision: true,
			toolCalling: true,
			thinking: true,
			supportsReasoningEffort: [
				'minimal',
				'low',
				'medium',
				'high'
			],
			defaultReasoningEffort: 'medium',
			maxInputTokens: 1048576,
			maxOutputTokens: 65536
		},
		'models/gemini-3.7-flash': {
			name: 'Gemini 3.7 Flash',
			vision: true,
			toolCalling: true,
			thinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high'
			],
			defaultReasoningEffort: 'medium',
			maxInputTokens: 1048576,
			maxOutputTokens: 65536
		},
		'models/gemini-3.8-flash': {
			name: 'Gemini 3.8 Flash',
			vision: true,
			toolCalling: true,
			thinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high'
			],
			defaultReasoningEffort: 'medium',
			maxInputTokens: 1048576,
			maxOutputTokens: 65536
		},
		'models/gemini-4-argon': {
			name: 'Gemini 4 Argon',
			vision: true,
			toolCalling: true,
			thinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high'
			],
			defaultReasoningEffort: 'medium',
			maxInputTokens: 983040,
			maxOutputTokens: 65536
		},
		'models/gemini-4-carbon': {
			name: 'Gemini 4 Carbon',
			vision: true,
			toolCalling: true,
			thinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high'
			],
			defaultReasoningEffort: 'medium',
			maxInputTokens: 983040,
			maxOutputTokens: 65536
		},
		'models/gemini-4-hydrogen': {
			name: 'Gemini 4 Hydrogen',
			vision: true,
			toolCalling: true,
			thinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high',
				'xhigh'
			],
			defaultReasoningEffort: 'high',
			maxInputTokens: 983040,
			maxOutputTokens: 65536
		},
		'models/gemini-4-neon': {
			name: 'Gemini 4 Neon',
			vision: true,
			toolCalling: true,
			thinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high',
				'xhigh'
			],
			defaultReasoningEffort: 'high',
			maxInputTokens: 983040,
			maxOutputTokens: 65536
		}
	},
	Groq: {
		'qwen-qwq-32b': {
			name: 'Qwen QWQ 32B',
			toolCalling: true,
			vision: false,
			maxInputTokens: 131072,
			maxOutputTokens: 8192
		},
		'qwen-2.5-coder-32b': {
			name: 'Qwen 2.5 Coder 32B',
			toolCalling: true,
			vision: false,
			maxInputTokens: 131072,
			maxOutputTokens: 8192
		},
		'qwen-2.5-32b': {
			name: 'Qwen 2.5 32B',
			toolCalling: true,
			vision: false,
			maxInputTokens: 131072,
			maxOutputTokens: 8192
		},
		'deepseek-r1-distill-qwen-32b': {
			name: 'DeepSeek R1 Distill Qwen 32B',
			toolCalling: true,
			vision: false,
			maxInputTokens: 131072,
			maxOutputTokens: 16384
		},
		'deepseek-r1-distill-llama-70b': {
			name: 'DeepSeek R1 Distill Llama 70B',
			toolCalling: true,
			vision: false,
			maxInputTokens: 131072,
			maxOutputTokens: 8192
		},
		'llama-3.3-70b-versatile': {
			name: 'Llama 3.3 70B Versatile',
			toolCalling: true,
			vision: false,
			maxInputTokens: 131072,
			maxOutputTokens: 32768
		},
		'llama-3.1-8b-instant': {
			name: 'Llama 3.1 8B Instant',
			toolCalling: true,
			vision: false,
			maxInputTokens: 131072,
			maxOutputTokens: 8192
		},
		'mixtral-8x7b-32768': {
			name: 'Mixtral 8x7B 32768',
			toolCalling: true,
			vision: false,
			maxInputTokens: 32768,
			maxOutputTokens: 8192
		},
		'gemma2-9b-it': {
			name: 'Gemma2 9B IT',
			toolCalling: true,
			vision: false,
			maxInputTokens: 8192,
			maxOutputTokens: 8192
		},
		'openai/gpt-oss-20b': {
			name: 'GPT OSS 20b',
			toolCalling: true,
			vision: false,
			maxInputTokens: 100000,
			maxOutputTokens: 30000
		},
		'openai/gpt-oss-120b': {
			name: 'GPT OSS 120b',
			toolCalling: true,
			vision: false,
			maxInputTokens: 100000,
			maxOutputTokens: 30000
		}
	},
	xAI: {
		'grok-3-mini': {
			name: 'Grok 3 Mini',
			toolCalling: true,
			vision: false,
			maxInputTokens: 80000,
			maxOutputTokens: 30000
		},
		'grok-4.20-multi-agent-0309': {
			name: 'Grok 4.20 Multi-Agent',
			toolCalling: true,
			vision: true,
			thinking: true,
			maxInputTokens: 968000,
			maxOutputTokens: 32000
		},
		'grok-4.20-0309-reasoning': {
			name: 'Grok 4.20 Reasoning',
			toolCalling: true,
			vision: true,
			thinking: true,
			maxInputTokens: 968000,
			maxOutputTokens: 32000
		},
		'grok-4.20-0309-non-reasoning': {
			name: 'Grok 4.20 Non-Reasoning',
			toolCalling: true,
			vision: true,
			maxInputTokens: 968000,
			maxOutputTokens: 32000
		},
		'grok-4.3': {
			name: 'Grok 4.3',
			toolCalling: true,
			vision: true,
			thinking: true,
			supportsReasoningEffort: [
				'none',
				'low',
				'medium',
				'high',
				'xhigh'
			],
			defaultReasoningEffort: 'low',
			maxInputTokens: 968000,
			maxOutputTokens: 32000
		},
		'grok-4.5': {
			name: 'Grok 4.5',
			toolCalling: true,
			vision: true,
			thinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high',
				'xhigh'
			],
			defaultReasoningEffort: 'high',
			maxInputTokens: 372000,
			maxOutputTokens: 128000
		},
		'grok-4.6': {
			name: 'Grok 4.6',
			toolCalling: true,
			vision: true,
			thinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high',
				'xhigh'
			],
			defaultReasoningEffort: 'high',
			maxInputTokens: 372000,
			maxOutputTokens: 128000
		},
		'grok-4.7': {
			name: 'Grok 4.7',
			toolCalling: true,
			vision: true,
			thinking: true,
			supportsReasoningEffort: [
				'low',
				'medium',
				'high',
				'xhigh'
			],
			defaultReasoningEffort: 'high',
			maxInputTokens: 372000,
			maxOutputTokens: 128000
		}
	}
} as unknown as Record<string, BYOKKnownModels>;
