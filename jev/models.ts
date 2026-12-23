export interface TierModel {
	provider: string;
	id: string;
}

/** Every model the router uses. Change a model id or provider here only. */
export const MODELS = {
	flash: { provider: "opencode-go", id: "deepseek-v4.1-flash" },
	sonnet: { provider: "anthropic", id: "claude-sonnet-5-6" },
	luna: { provider: "openai-codex", id: "gpt-5.6-luna" },
	opus: { provider: "anthropic", id: "claude-opus-5-6" },
	astra: { provider: "openai-codex", id: "gpt-6.3-astra" },
} as const satisfies Record<string, TierModel>;
