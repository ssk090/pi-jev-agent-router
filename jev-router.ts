import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { route, type JevState } from "./jev/router.ts";

export default function (pi: ExtensionAPI) {
	pi.registerVirtualModel<JevState>({
		provider: "jev",
		id: "auto",
		name: "Auto (Jev)",
		thinkingLevels: ["low", "medium", "high", "xhigh"],
		contextWindow: 1_000_000,
		maxTokens: 128_000,
		route,
	});
}
