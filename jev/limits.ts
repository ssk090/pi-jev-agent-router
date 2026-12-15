import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

/** At or above this percent used, a subscription counts as about to exhaust. */
export const NEAR_LIMIT = 90;

const CACHE_MS = 5 * 60_000;
const cache = new Map<string, { at: number; near: boolean }>();

const percent = (value: unknown): number =>
	typeof value === "number" && Number.isFinite(value) ? value : 0;

const maxPercent = (values: unknown[]): number => Math.max(0, ...values.map(percent));

function accountId(token: string): string | undefined {
	try {
		const payload = token.split(".")[1];
		const claims = payload ? JSON.parse(Buffer.from(payload, "base64url").toString()) : undefined;
		const id = claims?.["https://api.openai.com/auth"]?.chatgpt_account_id;
		return typeof id === "string" ? id : undefined;
	} catch {
		return undefined;
	}
}

interface Usage {
	url: string;
	headers(apiKey: string, base?: Record<string, string>): Record<string, string>;
	percent(body: any): number;
}

const USAGE: Record<string, Usage> = {
	anthropic: {
		url: "https://api.anthropic.com/api/oauth/usage",
		headers: (apiKey, base) => ({
			...base,
			Authorization: `Bearer ${apiKey}`,
			"anthropic-beta": "oauth-2025-04-20",
		}),
		percent: (b) =>
			maxPercent([
				b?.five_hour?.utilization,
				b?.seven_day?.utilization,
				...(Array.isArray(b?.limits) ? b.limits.map((limit: any) => limit?.percent) : []),
			]),
	},
	"openai-codex": {
		url: "https://chatgpt.com/backend-api/codex/usage",
		headers: (apiKey, base) => {
			const headers: Record<string, string> = { ...base, Authorization: `Bearer ${apiKey}` };
			const account = accountId(apiKey);
			if (account) headers["chatgpt-account-id"] = account;
			return headers;
		},
		percent: (b) =>
			b?.rate_limit?.limit_reached
				? 100
				: maxPercent([b?.rate_limit?.primary_window?.used_percent, b?.rate_limit?.secondary_window?.used_percent]),
	},
};

async function usagePercent(ctx: ExtensionContext, provider: string): Promise<number | undefined> {
	const usage = USAGE[provider];
	const model = ctx.modelRegistry.getAll().find((candidate) => candidate.provider === provider);
	if (!usage || !model) return undefined;
	const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);
	if (!auth.ok || !auth.apiKey) return undefined;
	const res = await fetch(usage.url, {
		headers: usage.headers(auth.apiKey, auth.headers),
		signal: AbortSignal.timeout(5_000),
	});
	if (!res.ok) return undefined;
	return usage.percent(await res.json());
}

/** Unknown usage counts as available and is cached for a few minutes. */
export async function isNearLimit(ctx: ExtensionContext, provider: string): Promise<boolean> {
	const hit = cache.get(provider);
	if (hit && Date.now() - hit.at < CACHE_MS) return hit.near;
	const used = await usagePercent(ctx, provider).catch(() => undefined);
	const near = used !== undefined && used >= NEAR_LIMIT;
	cache.set(provider, { at: Date.now(), near });
	return near;
}
