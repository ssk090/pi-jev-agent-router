export type Tier = "low" | "medium" | "high";

export interface TierModel {
	provider: string;
	id: string;
}

/** Best model first; later entries are fallbacks on another subscription. */
export const TIER_CANDIDATES: Record<Tier, readonly [TierModel, ...TierModel[]]> = {
	// Normal 1214: same weights as -fast, half the price. -fast is for latency-sensitive interactive loops only.
	low: [{ provider: "opencode-go", id: "deepseek-v4.1-flash" }],
	medium: [
		{ provider: "anthropic", id: "claude-sonnet-5-6" },
		{ provider: "openai-codex", id: "gpt-5.6-luna" },
	],
	high: [
		{ provider: "anthropic", id: "claude-opus-5-6" },
		{ provider: "openai-codex", id: "gpt-6.3-astra" },
	],
};

const RANK: Record<Tier, number> = { low: 0, medium: 1, high: 2 };

const TASK_TIERS: Record<string, Tier> = {
	small: "low",
	autocomplete: "low",
	question: "low",
	trivial: "low",
	script: "low",
	ordinary: "medium",
	debugging: "medium",
	coding: "medium",
	refactoring: "medium",
	complex: "high",
	"complex-debugging": "high",
	"large-refactor": "high",
	spec: "high",
	planning: "high",
	orchestration: "high",
};

export interface ComplexitySignals {
	fileCount?: number;
	taskType?: string;
}

const tierForFiles = (count?: number): Tier | undefined =>
	count === undefined ? undefined : count <= 1 ? "low" : count < 5 ? "medium" : "high";

/** Highest tier any signal asks for; unknown task types count as medium. */
export function detectComplexity({ fileCount, taskType }: ComplexitySignals): Tier {
	const tiers = [
		tierForFiles(fileCount),
		taskType === undefined ? undefined : (TASK_TIERS[taskType] ?? "medium"),
	];
	return tiers.reduce<Tier>((highest, tier) => (tier && RANK[tier] > RANK[highest] ? tier : highest), "low");
}
