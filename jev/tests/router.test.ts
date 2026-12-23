import assert from "node:assert/strict";
import { test } from "node:test";
import registerJev from "../../jev-router.ts";
import { MODELS } from "../models.ts";

function loadRouter() {
	let definition: any;
	registerJev({
		registerVirtualModel(registered: any) {
			definition = registered;
		},
	} as any);
	assert.ok(definition, "router definition registered");
	return definition;
}

const ROUTER = loadRouter();
const INSTALLED = Object.values(MODELS);

const model = (provider: string, id: string) => ({ provider, id, name: id, reasoning: true });

function fakeContext(complexity?: "small" | "ordinary" | "complex") {
	const installed = new Map(INSTALLED.map(({ provider, id }) => [`${provider}/${id}`, model(provider, id)]));
	const classifier = complexity
		? {
				classify() {
					return {
						stopReason: "stop",
						answers: { size: { type: "choice", probabilities: { [complexity]: 1 } } },
					};
				},
			}
		: undefined;
	return {
		modelRegistry: {
			find(provider: string, id: string) {
				return installed.get(`${provider}/${id}`);
			},
			getAll() {
				return [];
			},
			findOfType(type: string, provider: string, id: string) {
				return type === "classifier" && provider === "typesafe" && id === "jev-latest"
					? classifier
					: undefined;
			},
			async classify(selected: any) {
				return selected.classify();
			},
		},
	};
}

function request(overrides: Record<string, unknown> = {}) {
	return {
		model: { provider: "jev", id: "auto", api: "pi-virtual" },
		thinkingLevel: "medium",
		reason: "continuation",
		messages: [{ role: "user", content: "do the thing" }],
		...overrides,
	};
}

test("failed medium planner escalates to the next candidate in the tier", async () => {
	const route = await ROUTER.route(
		request({
			reason: "retry",
			state: { phase: "planning", provider: MODELS.sonnet.provider, model: MODELS.sonnet.id, tier: "medium" },
			failed: {
				model: model(MODELS.sonnet.provider, MODELS.sonnet.id),
				thinkingLevel: "medium",
				message: { stopReason: "error", errorMessage: "boom" },
			},
		}),
		fakeContext(),
	);
	assert.equal(route.model.provider, MODELS.luna.provider);
	assert.equal(route.model.id, MODELS.luna.id);
	assert.deepEqual(route.state, {
		phase: "planning",
		provider: MODELS.luna.provider,
		model: MODELS.luna.id,
		tier: "medium",
	});
});

test("failed tier escalates to the next tier", async () => {
	const route = await ROUTER.route(
		request({
			reason: "retry",
			state: { phase: "planning", provider: MODELS.luna.provider, model: MODELS.luna.id, tier: "medium" },
			failed: {
				model: model(MODELS.luna.provider, MODELS.luna.id),
				thinkingLevel: "medium",
				message: { stopReason: "error", errorMessage: "boom" },
			},
		}),
		fakeContext(),
	);
	assert.equal(route.model.provider, MODELS.opus.provider);
	assert.equal(route.model.id, MODELS.opus.id);
	assert.deepEqual(route.state, {
		phase: "planning",
		provider: MODELS.opus.provider,
		model: MODELS.opus.id,
		tier: "high",
	});
});

test("failed low model escalates to the next tier and persists it", async () => {
	const route = await ROUTER.route(
		request({
			reason: "retry",
			state: { phase: "implementation", provider: MODELS.flash.provider, model: MODELS.flash.id, tier: "low" },
			failed: {
				model: model(MODELS.flash.provider, MODELS.flash.id),
				thinkingLevel: "medium",
				message: { stopReason: "error", errorMessage: "boom" },
			},
		}),
		fakeContext(),
	);
	assert.equal(route.model.provider, MODELS.sonnet.provider);
	assert.equal(route.model.id, MODELS.sonnet.id);
	assert.deepEqual(route.state, {
		phase: "implementation",
		provider: MODELS.sonnet.provider,
		model: MODELS.sonnet.id,
		tier: "medium",
	});
});

test("new complex user turn returns to planning", async () => {
	const route = await ROUTER.route(
		request({
			reason: "user",
			state: { phase: "implementation", provider: MODELS.flash.provider, model: MODELS.flash.id, tier: "low" },
		}),
		fakeContext("complex"),
	);
	assert.equal(route.model.provider, MODELS.opus.provider);
	assert.equal(route.model.id, MODELS.opus.id);
	assert.deepEqual(route.state, {
		phase: "planning",
		provider: MODELS.opus.provider,
		model: MODELS.opus.id,
		tier: "high",
	});
});

test("new user turn reclassifies even when the last response was a planner model", async () => {
	const route = await ROUTER.route(
		request({
			reason: "user",
			state: { phase: "implementation", provider: MODELS.sonnet.provider, model: MODELS.sonnet.id, tier: "medium" },
			previous: { model: model(MODELS.sonnet.provider, MODELS.sonnet.id), thinkingLevel: "medium" },
		}),
		fakeContext("complex"),
	);
	assert.equal(route.model.provider, MODELS.opus.provider);
	assert.equal(route.model.id, MODELS.opus.id);
	assert.deepEqual(route.state, {
		phase: "planning",
		provider: MODELS.opus.provider,
		model: MODELS.opus.id,
		tier: "high",
	});
});

test("new small user turn stays on low", async () => {
	const route = await ROUTER.route(
		request({
			reason: "user",
			state: { phase: "implementation", provider: MODELS.flash.provider, model: MODELS.flash.id, tier: "low" },
		}),
		fakeContext("small"),
	);
	assert.equal(route.model.provider, MODELS.flash.provider);
	assert.equal(route.model.id, MODELS.flash.id);
	assert.deepEqual(route.state, {
		phase: "implementation",
		provider: MODELS.flash.provider,
		model: MODELS.flash.id,
		tier: "low",
	});
});

test("PR tasks always use low without replacing planner state", async () => {
	const plannerState = { phase: "planning", provider: MODELS.opus.provider, model: MODELS.opus.id, tier: "high" };
	const route = await ROUTER.route(
		request({
			reason: "user",
			state: plannerState,
			messages: [{ role: "user", content: "open a PR for this" }],
		}),
		fakeContext(),
	);
	assert.equal(route.model.provider, MODELS.flash.provider);
	assert.equal(route.model.id, MODELS.flash.id);
	assert.equal(route.state, undefined);
});

test("mentioning a PR review does not force the low model", async () => {
	const route = await ROUTER.route(
		request({
			reason: "user",
			state: { phase: "planning", provider: MODELS.opus.provider, model: MODELS.opus.id, tier: "high" },
			messages: [{ role: "user", content: "review the PR carefully" }],
		}),
		fakeContext(),
	);
	assert.equal(route.model.provider, MODELS.opus.provider);
	assert.equal(route.model.id, MODELS.opus.id);
});
