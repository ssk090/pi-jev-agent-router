import type { ExtensionContext, ModelRoute, ModelRouteRequest } from "@earendil-works/pi-coding-agent";
import { isNearLimit } from "./limits.ts";
import { editedThisTurn, isPrTask, lastUserText, touchedFiles } from "./messages.ts";
import { detectComplexity, TIER_CANDIDATES, type Tier, type TierModel } from "./tiers.ts";

const LOW = TIER_CANDIDATES.low[0];
const TIER_ORDER: readonly Tier[] = ["low", "medium", "high"];
const PLANNER_TIERS: readonly Tier[] = ["medium", "high"];

export interface JevState {
	phase: "planning" | "implementation";
	provider?: string;
	model: string;
	tier?: Tier;
}

export type JevRequest = ModelRouteRequest<JevState>;

interface Selection {
	model: TierModel;
	tier: Tier;
}

const sameModel = (a: TierModel, b: TierModel): boolean => a.provider === b.provider && a.id === b.id;

const modelTier = (model: TierModel): Tier | undefined =>
	TIER_ORDER.find((tier) => TIER_CANDIDATES[tier].some((candidate) => sameModel(candidate, model)));

const isInstalled = (ctx: ExtensionContext, model: TierModel): boolean =>
	Boolean(ctx.modelRegistry.find(model.provider, model.id));

async function isAvailable(ctx: ExtensionContext, model: TierModel): Promise<boolean> {
	return isInstalled(ctx, model) && !(await isNearLimit(ctx, model.provider));
}

function lowState(phase: JevState["phase"] = "implementation"): JevState {
	return { phase, provider: LOW.provider, model: LOW.id, tier: "low" };
}

function stateFor({ model, tier }: Selection, phase: JevState["phase"] = "planning"): JevState {
	return { phase, provider: model.provider, model: model.id, tier };
}

function routeTo(
	request: JevRequest,
	ctx: ExtensionContext,
	model: TierModel,
	state?: JevState,
): ModelRoute<JevState> {
	const installed = ctx.modelRegistry.find(model.provider, model.id) ?? ctx.modelRegistry.find(LOW.provider, LOW.id);
	if (!installed) throw new Error(`Model ${model.provider}/${model.id} is not in the catalog`);
	return { model: installed, thinkingLevel: request.thinkingLevel, state };
}

function lowRoute(request: JevRequest, ctx: ExtensionContext, state?: JevState): ModelRoute<JevState> {
	return routeTo(request, ctx, LOW, state);
}

async function chooseTierModel(ctx: ExtensionContext, tier: Tier): Promise<TierModel | undefined> {
	for (const model of TIER_CANDIDATES[tier]) {
		if (await isAvailable(ctx, model)) return model;
	}
	return undefined;
}

function failureOrder(failed: TierModel, fallbackTier?: Tier): Selection[] {
	const failedTier = modelTier(failed) ?? fallbackTier ?? "low";
	const tierIndex = TIER_ORDER.indexOf(failedTier);
	const failedAt = TIER_CANDIDATES[failedTier].findIndex((candidate) => sameModel(candidate, failed));

	const sameTier = TIER_CANDIDATES[failedTier].slice(failedAt + 1).map((model) => ({ model, tier: failedTier }));
	const higherTiers = TIER_ORDER.slice(tierIndex + 1).flatMap((tier) =>
		TIER_CANDIDATES[tier].map((model) => ({ model, tier })),
	);
	const low = failedTier === "low" ? [] : TIER_CANDIDATES.low.map((model) => ({ model, tier: "low" as const }));
	return [...sameTier, ...higherTiers, ...low];
}

async function chooseFailureModel(
	ctx: ExtensionContext,
	failed: TierModel,
	fallbackTier?: Tier,
): Promise<Selection | undefined> {
	for (const candidate of failureOrder(failed, fallbackTier)) {
		if (await isAvailable(ctx, candidate.model)) return candidate;
	}
	return undefined;
}

function pickTaskType(probabilities: Record<string, number> = {}): string {
	if ((probabilities.complex ?? 0) >= 0.5) return "complex";
	return (probabilities.ordinary ?? 0) >= (probabilities.small ?? 0) ? "ordinary" : "small";
}

async function classifyTaskType(request: JevRequest, ctx: ExtensionContext): Promise<string | undefined> {
	const classifier = ctx.modelRegistry.findOfType("classifier", "typesafe", "jev-latest");
	if (!classifier) return undefined;
	const result = await ctx.modelRegistry.classify(
		classifier,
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
	return pickTaskType(answer.probabilities);
}

async function choosePlanningModel(
	request: JevRequest,
	ctx: ExtensionContext,
	keepPrevious = true,
): Promise<Selection | undefined> {
	const plannerModels = PLANNER_TIERS.flatMap((tier) => TIER_CANDIDATES[tier]);
	if (!plannerModels.some((model) => isInstalled(ctx, model))) return undefined;

	const previous = keepPrevious ? request.previous?.model : undefined;
	if (previous) {
		const kept = { provider: previous.provider, id: previous.id };
		const tier = modelTier(kept);
		if (tier && tier !== "low" && (await isAvailable(ctx, kept))) return { model: kept, tier };
	}

	const taskType = await classifyTaskType(request, ctx);
	if (!taskType) return undefined;
	const tier = detectComplexity({ fileCount: touchedFiles(request.messages), taskType });
	if (tier === "low") return undefined;
	const model = await chooseTierModel(ctx, tier);
	return model && { model, tier };
}

async function routeFailure(
	request: JevRequest,
	ctx: ExtensionContext,
	state?: JevState,
): Promise<ModelRoute<JevState> | undefined> {
	if (!request.failed) return undefined;
	const failed = { provider: request.failed.model.provider, id: request.failed.model.id };
	const next = await chooseFailureModel(ctx, failed, state?.tier);
	if (!next) return undefined;
	const phase = next.tier === "low" ? "implementation" : (state?.phase ?? "implementation");
	return routeTo(request, ctx, next.model, stateFor(next, phase));
}

async function routeNewUserTurn(
	request: JevRequest,
	ctx: ExtensionContext,
	state: JevState,
): Promise<ModelRoute<JevState>> {
	const planner = await choosePlanningModel(request, ctx, false);
	if (planner) return routeTo(request, ctx, planner.model, stateFor(planner));

	const isLow = sameModel({ provider: state.provider ?? "", id: state.model }, LOW) && state.tier === "low";
	return lowRoute(request, ctx, isLow ? state : lowState());
}

async function routePlanning(
	request: JevRequest,
	ctx: ExtensionContext,
	state: JevState,
): Promise<ModelRoute<JevState>> {
	if (editedThisTurn(request.messages)) return lowRoute(request, ctx, lowState());

	const provider = state.provider ?? TIER_CANDIDATES.high[0].provider;
	if (!(await isNearLimit(ctx, provider))) {
		return routeTo(request, ctx, { provider, id: state.model }, state);
	}

	const tier = state.tier ?? "high";
	const next = tier === "low" ? undefined : await chooseTierModel(ctx, tier);
	if (next) return routeTo(request, ctx, next, stateFor({ model: next, tier }));
	return lowRoute(request, ctx, lowState());
}

/** Resolve the model and state for a jev/auto request. */
export async function route(request: JevRequest, ctx: ExtensionContext): Promise<ModelRoute<JevState>> {
	if (request.reason === "direct") return lowRoute(request, ctx);

	const state = request.state;
	const failedRoute = await routeFailure(request, ctx, state);
	if (failedRoute) return failedRoute;

	if (isPrTask(request.messages)) return lowRoute(request, ctx);

	if (!state) {
		const planner = await choosePlanningModel(request, ctx);
		return planner
			? routeTo(request, ctx, planner.model, stateFor(planner))
			: lowRoute(request, ctx, lowState());
	}

	if (state.phase === "planning") return routePlanning(request, ctx, state);
	if (request.reason === "user") return routeNewUserTurn(request, ctx, state);

	const provider = state.provider ?? LOW.provider;
	return routeTo(request, ctx, { provider, id: state.model }, state);
}
