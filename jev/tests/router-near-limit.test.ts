import assert from "node:assert/strict";
import { after, test } from "node:test";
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
const model = (provider: string, id: string) => ({ provider, id, name: id, reasoning: true });
const INSTALLED = Object.values(MODELS).map(({ provider, id }) => model(provider, id));

const originalFetch = globalThis.fetch;
globalThis.fetch = (async (url: string | URL) => {
	if (String(url).includes("anthropic.com/api/oauth/usage")) {
		return new Response(JSON.stringify({ five_hour: { utilization: 95 }, seven_day: { utilization: 20 } }), {
			status: 200,
		});
	}
	if (String(url).includes("chatgpt.com/backend-api/codex/usage")) {
		return new Response(
			JSON.stringify({ rate_limit: { primary_window: { used_percent: 10 }, secondary_window: { used_percent: 5 } } }),
			{ status: 200 },
		);
	}
	throw new Error(`unexpected fetch: ${url}`);
}) as typeof fetch;
after(() => {
	globalThis.fetch = originalFetch;
});

const ctx = {
	modelRegistry: {
		find(provider: string, id: string) {
			return INSTALLED.find((candidate) => candidate.provider === provider && candidate.id === id);
		},
		getAll() {
			return INSTALLED;
		},
		async getApiKeyAndHeaders() {
			return { ok: true, apiKey: "token", headers: {} };
		},
	},
};

test("near-limit planner moves to the other subscription", async () => {
	const route = await ROUTER.route(
		{
			model: { provider: "jev", id: "auto", api: "pi-virtual" },
			thinkingLevel: "medium",
			reason: "continuation",
			state: { phase: "planning", provider: MODELS.sonnet.provider, model: MODELS.sonnet.id, tier: "medium" },
			messages: [{ role: "user", content: "continue" }],
		},
		ctx,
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
