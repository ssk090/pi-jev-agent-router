/**
 * Model routing config for the Jev extension (`jev/auto`): one static model per complexity tier.
 *
 * Providers here are the three existing subscriptions. Nothing new is introduced:
 * - opencode-go: OpenCode Go
 * - anthropic: Claude Code Pro
 * - openai-codex: Codex Plus
 *
 * Cost rises sharply per tier, so a task starts low and only escalates on evidence.
 */

export type Tier = "low" | "medium" | "high";

export interface TierModel {
	provider: string;
	id: string;
}

/**
 * Models each tier may run on, best first. Edit these lists to re-point a tier; nothing else needs
 * to change.
 *
 * The second entry is the same tier on the other subscription. When the first subscription is
 * about to exhaust its limit, the next entry runs instead (see limits.ts). OpenCode Go (low) is
 * never checked for usage; it is only replaced when a request fails.
 */
export const TIER_CANDIDATES: Record<Tier, readonly [TierModel, ...TierModel[]]> = {
	// Simple scripts, quick questions, boilerplate, edits to one small file.
	// OpenCode Go serves the 1214 release under the unchanged id `deepseek-v4.1-flash`.
	low: [{ provider: "opencode-go", id: "deepseek-v4.1-flash" }],
	// Everyday debugging, features, refactors across a few files.
	medium: [
		{ provider: "anthropic", id: "claude-sonnet-5-5" }, // Claude Code Pro
		{ provider: "openai-codex", id: "gpt-5.6-luna" }, // Codex Plus, when Claude is near its limit
	],
	// Hard or multi-layered debugging, large changes, spec writing, orchestration.
	high: [
		{ provider: "anthropic", id: "claude-opus-5-5" }, // Claude Code Pro, better at planning
		{ provider: "openai-codex", id: "gpt-6.3-astra" }, // Codex Plus, when Claude is near its limit
	],
};

const RANK: Record<Tier, number> = { low: 0, medium: 1, high: 2 };

/**
 * Task type to tier. Includes the classifier's choice labels (small/ordinary/complex) and the
 * task names callers may pass. An unknown type counts as medium, never high, so a typo cannot
 * silently bill the most expensive model.
 */
const TASK_TIERS: Record<string, Tier> = {
	// LOW
	small: "low",
	autocomplete: "low",
	question: "low",
	trivial: "low",
	script: "low",
	// MEDIUM
	ordinary: "medium",
	debugging: "medium",
	coding: "medium",
	refactoring: "medium",
	// HIGH
	complex: "high",
	"complex-debugging": "high",
	"large-refactor": "high",
	spec: "high",
	planning: "high",
	orchestration: "high",
};

export interface ComplexitySignals {
	/** Distinct files the task touches. */
	fileCount?: number;
	taskType?: string;
}

const countTier = (count?: number): Tier | undefined =>
	count === undefined ? undefined : count <= 1 ? "low" : count < 5 ? "medium" : "high";

/**
 * Tier of a task: the highest tier any signal asks for, because a model that is too weak costs a
 * failed attempt. Missing signals are skipped; no signal at all is low.
 */
export function detectComplexity(signals: ComplexitySignals): Tier {
	const tiers = [
		countTier(signals.fileCount),
		signals.taskType === undefined ? undefined : (TASK_TIERS[signals.taskType] ?? "medium"),
	];
	return tiers.reduce<Tier>((highest, tier) => (tier && RANK[tier] > RANK[highest] ? tier : highest), "low");
}
