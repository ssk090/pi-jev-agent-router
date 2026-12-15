/**
 * Subscription usage checks for Claude Code Pro (anthropic) and Codex Plus (openai-codex).
 *
 * Each provider reports how much of its rolling windows is used. When the busiest window is at or
 * above NEAR_LIMIT percent, that subscription counts as about to exhaust and the router moves to
 * the other subscription's model for the same tier.
 *
 * OpenCode Go is deliberately not checked: it is the cheap fallback and its window refills fast.
 * Unknown usage (no credentials, offline, endpoint change) counts as available, so a broken usage
 * endpoint never blocks a request.
 */

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

/** A subscription at or above this percentage of any window counts as about to exhaust. */
export const NEAR_LIMIT = 90;

const CACHE_MS = 5 * 60_000;

const USAGE_URLS: Record<string, string> = {
	anthropic: "https://api.anthropic.com/api/oauth/usage",
	"openai-codex": "https://chatgpt.com/backend-api/codex/usage",
};

const cache = new Map<string, { at: number; near: boolean }>();

const num = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/** Highest percentage used across the windows a usage response reports. */
function usedPercent(provider: string, body: unknown): number {
	// Response shapes are provider-owned; only the percentages are read.
	const b = body as any;
	if (provider === "anthropic") {
		const limits = Array.isArray(b?.limits) ? b.limits.map((limit: any) => limit?.percent) : [];
		return Math.max(num(b?.five_hour?.utilization), num(b?.seven_day?.utilization), ...limits.map(num));
	}
	if (provider === "openai-codex") {
		if (b?.rate_limit?.limit_reached) return 100;
		return Math.max(
			num(b?.rate_limit?.primary_window?.used_percent),
			num(b?.rate_limit?.secondary_window?.used_percent),
		);
	}
	return 0;
}

/** ChatGPT account id from the Codex access token; the usage endpoint rejects requests without it. */
function accountId(token: string): string | undefined {
	try {
		const payload = token.split(".")[1];
		if (!payload) return undefined;
		const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
		const id = claims?.["https://api.openai.com/auth"]?.chatgpt_account_id;
		return typeof id === "string" ? id : undefined;
	} catch {
		return undefined;
	}
}

async function usagePercent(ctx: ExtensionContext, provider: string): Promise<number | undefined> {
	const url = USAGE_URLS[provider];
	const model = ctx.modelRegistry.getAll().find((candidate) => candidate.provider === provider);
	if (!url || !model) return undefined;
	// Request-time auth, so an expired token is refreshed by Pi instead of failing the check.
	const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);
	if (!auth.ok || !auth.apiKey) return undefined;
	const headers: Record<string, string> = { ...auth.headers, Authorization: `Bearer ${auth.apiKey}` };
	if (provider === "anthropic") headers["anthropic-beta"] = "oauth-2025-04-20";
	if (provider === "openai-codex") {
		const account = accountId(auth.apiKey);
		if (account) headers["chatgpt-account-id"] = account;
	}
	const res = await fetch(url, { headers, signal: AbortSignal.timeout(5_000) });
	if (!res.ok) return undefined;
	return usedPercent(provider, await res.json());
}

/**
 * Whether a subscription is at or past NEAR_LIMIT of any window. False while unknown, and cached
 * for a few minutes so routing does not wait on the usage endpoint every request.
 */
export async function isNearLimit(ctx: ExtensionContext, provider: string): Promise<boolean> {
	const hit = cache.get(provider);
	if (hit && Date.now() - hit.at < CACHE_MS) return hit.near;
	const percent = await usagePercent(ctx, provider).catch(() => undefined);
	const near = percent !== undefined && percent >= NEAR_LIMIT;
	cache.set(provider, { at: Date.now(), near });
	return near;
}
