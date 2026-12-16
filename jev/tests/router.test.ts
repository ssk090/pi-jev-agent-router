import assert from "node:assert/strict";
import { test } from "node:test";
import registerJev from "../../jev-router.ts";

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
const MODELS: ReadonlyArray<[string, string]> = [
	["opencode-go", "deepseek-v4.1-flash-fast"],
	["anthropic", "claude-sonnet-5-5"],
	["openai-codex", "gpt-5.6-luna"],
	["anthropic", "claude-opus-5-5"],
	["openai-codex", "gpt-6.3-astra"],
];

const model = (provider: string, id: string) => ({ provider, id, name: id, reasoning: true });

function fakeContext(complexity?: "small" | "ordinary" | "complex") {
	const installed = new Map(MODELS.map(([provider, id]) => [`${provider}/${id}`, model(provider, id)]));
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
			state: { phase: "planning", provider: "anthropic", model: "claude-sonnet-5-5", tier: "medium" },
			failed: {
				model: model("anthropic", "claude-sonnet-5-5"),
				thinkingLevel: "medium",
				message: { stopReason: "error", errorMessage: "boom" },
			},
		}),
		fakeContext(),
	);
	assert.equal(route.model.provider, "openai-codex");
	assert.equal(route.model.id, "gpt-5.6-luna");
	assert.deepEqual(route.state, {
		phase: "planning",
		provider: "openai-codex",
		model: "gpt-5.6-luna",
		tier: "medium",
	});
});

test("failed tier escalates to the next tier", async () => {
	const route = await ROUTER.route(
		request({
			reason: "retry",
			state: { phase: "planning", provider: "openai-codex", model: "gpt-5.6-luna", tier: "medium" },
			failed: {
				model: model("openai-codex", "gpt-5.6-luna"),
				thinkingLevel: "medium",
				message: { stopReason: "error", errorMessage: "boom" },
			},
		}),
		fakeContext(),
	);
	assert.equal(route.model.provider, "anthropic");
	assert.equal(route.model.id, "claude-opus-5-5");
	assert.deepEqual(route.state, {
		phase: "planning",
		provider: "anthropic",
		model: "claude-opus-5-5",
		tier: "high",
	});
});

test("failed low model escalates to the next tier and persists it", async () => {
	const route = await ROUTER.route(
		request({
			reason: "retry",
			state: { phase: "implementation", provider: "opencode-go", model: "deepseek-v4.1-flash-fast", tier: "low" },
			failed: {
				model: model("opencode-go", "deepseek-v4.1-flash-fast"),
				thinkingLevel: "medium",
				message: { stopReason: "error", errorMessage: "boom" },
			},
		}),
		fakeContext(),
	);
	assert.equal(route.model.provider, "anthropic");
	assert.equal(route.model.id, "claude-sonnet-5-5");
	assert.deepEqual(route.state, {
		phase: "implementation",
		provider: "anthropic",
		model: "claude-sonnet-5-5",
		tier: "medium",
	});
});

test("new complex user turn returns to planning", async () => {
	const route = await ROUTER.route(
		request({
			reason: "user",
			state: { phase: "implementation", provider: "opencode-go", model: "deepseek-v4.1-flash-fast", tier: "low" },
		}),
		fakeContext("complex"),
	);
	assert.equal(route.model.provider, "anthropic");
	assert.equal(route.model.id, "claude-opus-5-5");
	assert.deepEqual(route.state, {
		phase: "planning",
		provider: "anthropic",
		model: "claude-opus-5-5",
		tier: "high",
	});
});

test("new user turn reclassifies even when the last response was a planner model", async () => {
	const route = await ROUTER.route(
		request({
			reason: "user",
			state: { phase: "implementation", provider: "anthropic", model: "claude-sonnet-5-5", tier: "medium" },
			previous: { model: model("anthropic", "claude-sonnet-5-5"), thinkingLevel: "medium" },
		}),
		fakeContext("complex"),
	);
	assert.equal(route.model.provider, "anthropic");
	assert.equal(route.model.id, "claude-opus-5-5");
	assert.deepEqual(route.state, {
		phase: "planning",
		provider: "anthropic",
		model: "claude-opus-5-5",
		tier: "high",
	});
});

test("new small user turn stays on low", async () => {
	const route = await ROUTER.route(
		request({
			reason: "user",
			state: { phase: "implementation", provider: "opencode-go", model: "deepseek-v4.1-flash-fast", tier: "low" },
		}),
		fakeContext("small"),
	);
	assert.equal(route.model.provider, "opencode-go");
	assert.equal(route.model.id, "deepseek-v4.1-flash-fast");
	assert.deepEqual(route.state, {
		phase: "implementation",
		provider: "opencode-go",
		model: "deepseek-v4.1-flash-fast",
		tier: "low",
	});
});

test("PR tasks always use low without replacing planner state", async () => {
	const plannerState = { phase: "planning", provider: "anthropic", model: "claude-opus-5-5", tier: "high" };
	const route = await ROUTER.route(
		request({
			reason: "user",
			state: plannerState,
			messages: [{ role: "user", content: "open a PR for this" }],
		}),
		fakeContext(),
	);
	assert.equal(route.model.provider, "opencode-go");
	assert.equal(route.model.id, "deepseek-v4.1-flash-fast");
	assert.equal(route.state, undefined);
});

test("mentioning a PR review does not force the low model", async () => {
	const route = await ROUTER.route(
		request({
			reason: "user",
			state: { phase: "planning", provider: "anthropic", model: "claude-opus-5-5", tier: "high" },
			messages: [{ role: "user", content: "review the PR carefully" }],
		}),
		fakeContext(),
	);
	assert.equal(route.model.provider, "anthropic");
	assert.equal(route.model.id, "claude-opus-5-5");
});
