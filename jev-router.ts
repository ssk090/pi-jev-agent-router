/**
 * Jev router - a virtual model that plans on a strong model and implements on a cheap one.
 *
 * Registers `jev/auto`, which routes between three providers. The Jev classifier rates the first
 * user message as small, ordinary, or complex (without TypeSafe credentials everything counts as small).
 *
 * Models and tiers live in ./jev/tiers.ts. In short:
 *
 * - HIGH (Claude Code Pro): Claude Opus 5.5 plans and makes the first edit.
 * - MEDIUM (Claude Code Pro): Claude Sonnet 5.5 plans and makes the first edit.
 * - LOW, and implementation after the first edit (OpenCode Go): DeepSeek V4.1 Flash.
 *   Also used for every tier when the planner model is not installed.
 *   No Claude model is used for low-complexity queries.
 *
 * Before using Claude or Codex, the matching subscription's usage is checked (limits.ts). When it
 * is at or above its near-limit threshold, the same tier runs on the other subscription's model:
 * Codex Luna instead of Sonnet, Codex Sol instead of Opus. When both are nearly used up, the low
 * tier handles the turn. OpenCode Go usage is not checked.
 *
 * The planning model explores, plans, and makes the first edit. After the first successful `edit`
 * or `write` tool call, the next request of the same turn goes to the low tier. A later user
 * message re-runs the classifier, so a hard follow-up can return to planning (at the cost of a
 * prompt-cache miss).
 *
 * A failed request escalates to the next candidate in the tier, then to the next tier, and the
 * new model is saved in router state. Requests outside the agent loop, such as compaction
 * summaries, go to the low tier.
 *
 * The phase is router state: Pi stores it on the session branch, so it follows the session tree
 * and survives compaction. The selected thinking level passes through as the reasoning effort of
 * the chosen model (levels the low tier does not support are clamped).
 *
 * Raising a PR or writing its title/description always goes to the low tier, whatever the tier.
 *
 * Requires opencode-go credentials; claude planning is optional.
 * Usage: pi -e ./jev-router.ts --model jev/auto
 */

import type { Message } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext, ModelRoute, ModelRouteRequest } from "@earendil-works/pi-coding-agent";
import { detectComplexity, TIER_CANDIDATES, type Tier, type TierModel } from "./jev/tiers.ts";
import { isNearLimit } from "./jev/limits.ts";

const LOW = TIER_CANDIDATES.low[0];
/** Tools whose call arguments name a file, for the file-count signal. */
const FILE_TOOLS = new Set(["read", "edit", "write"]);
const PATH_ARGS = ["path", "file_path", "filePath"];

/** Tools whose successful result means implementation has started. */
const EDIT_TOOLS = new Set(["edit", "write"]);

/** Raising a PR or writing its title/description: mechanical work, always the low tier. */
const PR_TASK =
	/\b(?:(?:raise|open|create|make|submit|write|generate|draft)\b[^.\n]{0,20}\b(?:prs?|pull requests?)|(?:prs?|pull requests?)\s+(?:title|desc\w*|body|summary))\b/i;

interface JevState {
	phase: "planning" | "implementation";
	/** Planning model provider; absent in states written before the tier config. */
	provider?: string;
	/** Model for this phase. */
	model: string;
	/** Complexity tier of the planning model; absent in old states. */
	tier?: Tier;
}

type JevRequest = ModelRouteRequest<JevState>;

function routeTo(
	request: JevRequest,
	ctx: ExtensionContext,
	provider: string,
	id: string,
	state?: JevState,
): ModelRoute<JevState> {
	// A session may carry a planner that is no longer installed: use the low tier.
	const model = ctx.modelRegistry.find(provider, id) ?? ctx.modelRegistry.find(LOW.provider, LOW.id);
	if (!model) throw new Error(`Model ${provider}/${id} is not in the catalog`);
	return { model, thinkingLevel: request.thinkingLevel, state };
}

function lastUserText(messages: readonly Message[]): string {
	const content = messages.filter((message) => message.role === "user").at(-1)?.content ?? "";
	if (typeof content === "string") return content;
	return content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
}

/** Whether a tool call since the last user message edited a file successfully. */
function editedThisTurn(messages: readonly Message[]): boolean {
	const lastUser = messages.findLastIndex((message) => message.role === "user");
	return messages
		.slice(lastUser + 1)
		.some((message) => message.role === "toolResult" && EDIT_TOOLS.has(message.toolName) && !message.isError);
}

/** Distinct files the conversation has touched: the file-count complexity signal. */
function touchedFiles(messages: readonly Message[]): number | undefined {
	const paths = new Set<string>();
	for (const message of messages) {
		if (message.role !== "assistant") continue;
		for (const block of message.content) {
			if (block.type !== "toolCall" || !FILE_TOOLS.has(block.name)) continue;
			const path = PATH_ARGS.map((key) => block.arguments[key]).find((value) => typeof value === "string");
			if (typeof path === "string") paths.add(path);
		}
	}
	return paths.size || undefined;
}

/** First model for the tier that is installed and whose subscription is not about to exhaust. */
async function chooseTierModel(ctx: ExtensionContext, tier: Tier): Promise<TierModel | undefined> {
	for (const model of TIER_CANDIDATES[tier]) {
		if (!ctx.modelRegistry.find(model.provider, model.id)) continue;
		if (!(await isNearLimit(ctx, model.provider))) return model;
	}
	// Every subscription for this tier is nearly used up: keep the cheap tier instead.
	return undefined;
}

/** Tier a model belongs to, if it is one of the planner models. */
function plannerTier(model: TierModel): Tier | undefined {
	return (["medium", "high"] as const).find((tier) =>
		TIER_CANDIDATES[tier].some((candidate) => candidate.provider === model.provider && candidate.id === model.id),
	);
}

/** Planning model for a new session, or undefined when the low tier should handle all of it. */
async function choosePlanningModel(
	request: JevRequest,
	ctx: ExtensionContext,
	keepPrevious = true,
): Promise<{ model: TierModel; tier: Tier } | undefined> {
	const plannerTiers = [TIER_CANDIDATES.medium, TIER_CANDIDATES.high];
	if (!plannerTiers.some((tier) => tier.some((model) => ctx.modelRegistry.find(model.provider, model.id))))
		return undefined;
	// Keep a planner the session already uses, so switching to jev/auto costs no cache miss.
	const previous = keepPrevious ? request.previous?.model : undefined;
	if (previous) {
		const kept = { provider: previous.provider, id: previous.id };
		const tier = plannerTier(kept);
		if (tier && ctx.modelRegistry.find(kept.provider, kept.id) && !(await isNearLimit(ctx, kept.provider)))
			return { model: kept, tier };
	}

	const jev = ctx.modelRegistry.findOfType("classifier", "typesafe", "jev-latest");
	if (!jev) return undefined;
	const result = await ctx.modelRegistry.classify(
		jev,
		{
			state: { prompt: lastUserText(request.messages).slice(0, 16_000) },
			questions: {
				size: {
					type: "choice",
					instructions: "How demanding is the software engineering work requested in `prompt`?",
					criteria: {
						small: "Quick questions, lookups, trivial edits, or chit-chat",
						ordinary: "Ordinary features, fixes, reviews, or explanations",
						complex: "Subtle design, cross-cutting changes, or hard debugging",
					},
				},
			},
		},
		{ signal: request.signal },
	);
	const answer = result.stopReason === "stop" ? result.answers.size : undefined;
	if (answer?.type !== "choice") return undefined;
	const p = answer.probabilities;
	const taskType = (p.complex ?? 0) >= 0.5 ? "complex" : (p.ordinary ?? 0) >= (p.small ?? 0) ? "ordinary" : "small";
	// The classifier cannot see the repository, so the files already touched can raise the tier.
	const tier = detectComplexity({ fileCount: touchedFiles(request.messages), taskType });
	// LOW runs entirely on the low tier: no Claude planner for it.
	if (tier === "low") return undefined;
	const model = await chooseTierModel(ctx, tier);
	return model && { model, tier };
}

const TIER_ORDER: readonly Tier[] = ["low", "medium", "high"];

function sameModel(a: TierModel, b: TierModel): boolean {
	return a.provider === b.provider && a.id === b.id;
}

function modelTier(model: TierModel): Tier | undefined {
	return TIER_ORDER.find((tier) => TIER_CANDIDATES[tier].some((candidate) => sameModel(candidate, model)));
}

/** Order in which to retry after a failure: the rest of the tier, higher tiers, then low as a last resort. */
function failureCandidates(failed: TierModel, fallbackTier?: Tier): { model: TierModel; tier: Tier }[] {
	const failedTier = modelTier(failed) ?? fallbackTier ?? "low";
	const tierIndex = TIER_ORDER.indexOf(failedTier);
	const current = TIER_CANDIDATES[failedTier];
	const failedAt = current.findIndex((candidate) => sameModel(candidate, failed));
	const candidates: { model: TierModel; tier: Tier }[] = [];
	for (const candidate of current.slice(failedAt + 1)) candidates.push({ model: candidate, tier: failedTier });
	for (const tier of TIER_ORDER.slice(tierIndex + 1))
		for (const candidate of TIER_CANDIDATES[tier]) candidates.push({ model: candidate, tier });
	if (failedTier !== "low")
		for (const candidate of TIER_CANDIDATES.low) candidates.push({ model: candidate, tier: "low" });
	return candidates;
}

async function chooseFailureModel(
	ctx: ExtensionContext,
	failed: TierModel,
	fallbackTier?: Tier,
): Promise<{ model: TierModel; tier: Tier } | undefined> {
	for (const candidate of failureCandidates(failed, fallbackTier)) {
		if (!ctx.modelRegistry.find(candidate.model.provider, candidate.model.id)) continue;
		if (await isNearLimit(ctx, candidate.model.provider)) continue;
		return candidate;
	}
	return undefined;
}

function lowState(phase: JevState["phase"] = "implementation"): JevState {
	return { phase, provider: LOW.provider, model: LOW.id, tier: "low" };
}

export default function (pi: ExtensionAPI) {
	pi.registerVirtualModel<JevState>({
		provider: "jev",
		id: "auto",
		name: "Auto (Jev)",
		thinkingLevels: ["low", "medium", "high", "xhigh"],
		// Shared by the planning and low tier models; shown before the first response.
		contextWindow: 1_000_000,
		maxTokens: 128_000,
		async route(request, ctx) {
			if (request.reason === "direct") return routeTo(request, ctx, LOW.provider, LOW.id);
			const state = request.state;
			// A failed request moves to the next candidate or tier, and the new model sticks.
			if (request.failed) {
				const failed = { provider: request.failed.model.provider, id: request.failed.model.id };
				const next = await chooseFailureModel(ctx, failed, state?.tier);
				if (next) {
					const phase = next.tier === "low" ? "implementation" : (state?.phase ?? "implementation");
					return routeTo(request, ctx, next.model.provider, next.model.id, {
						phase,
						provider: next.model.provider,
						model: next.model.id,
						tier: next.tier,
					});
				}
			}
			// State is left untouched, so the next non-PR message returns to the session's planner.
			if (PR_TASK.test(lastUserText(request.messages))) return routeTo(request, ctx, LOW.provider, LOW.id);
			if (!state) {
				const planner = await choosePlanningModel(request, ctx);
				if (planner)
					return routeTo(request, ctx, planner.model.provider, planner.model.id, {
						phase: "planning",
						provider: planner.model.provider,
						model: planner.model.id,
						tier: planner.tier,
					});
				return routeTo(request, ctx, LOW.provider, LOW.id, lowState());
			}
			// The planning model made the first edit: hand the rest of the work to the low tier.
			if (state.phase === "planning" && editedThisTurn(request.messages)) {
				return routeTo(request, ctx, LOW.provider, LOW.id, lowState());
			}
			if (state.phase === "planning") {
				const provider = state.provider ?? TIER_CANDIDATES.high[0].provider;
				if (!(await isNearLimit(ctx, provider)))
					return routeTo(request, ctx, provider, state.model, state);
				// The planner's subscription is about to exhaust: finish this phase on another model.
				const tier = state.tier ?? "high";
				const next = tier === "low" ? undefined : await chooseTierModel(ctx, tier);
				if (next)
					return routeTo(request, ctx, next.provider, next.id, {
						phase: "planning",
						provider: next.provider,
						model: next.id,
						tier,
					});
				// No subscription left for this tier: finish on the cheap tier and stay there.
				return routeTo(request, ctx, LOW.provider, LOW.id, lowState());
			}
			if (state.phase === "implementation") {
				// A new user turn may be a hard follow-up: re-run the classifier and allow planning again.
				if (request.reason === "user") {
					const planner = await choosePlanningModel(request, ctx, false);
					if (planner)
						return routeTo(request, ctx, planner.model.provider, planner.model.id, {
							phase: "planning",
							provider: planner.model.provider,
							model: planner.model.id,
							tier: planner.tier,
						});
					if (state.provider === LOW.provider && state.model === LOW.id && state.tier === "low")
						return routeTo(request, ctx, LOW.provider, LOW.id, state);
					return routeTo(request, ctx, LOW.provider, LOW.id, lowState());
				}
				// An escalated implementation model stays sticky until the next user turn.
				const provider = state.provider ?? LOW.provider;
				return routeTo(request, ctx, provider, state.model, state);
			}
		},
	});
}
