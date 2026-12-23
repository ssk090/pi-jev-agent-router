import { MODELS, type TierModel } from "./models.ts";

export type { TierModel };
export type Tier = "low" | "medium" | "high";

/** Best model first; later entries are fallbacks on another subscription. */
export const TIER_CANDIDATES: Record<Tier, readonly [TierModel, ...TierModel[]]> = {
	low: [MODELS.flash],
	medium: [MODELS.sonnet, MODELS.luna],
	high: [MODELS.opus, MODELS.astra],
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
