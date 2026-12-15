import type { Message } from "@earendil-works/pi-ai";

const FILE_TOOLS = new Set(["read", "edit", "write"]);
const PATH_ARGS = ["path", "file_path", "filePath"];
const EDIT_TOOLS = new Set(["edit", "write"]);
const PR_TASK =
	/\b(?:(?:raise|open|create|make|submit|write|generate|draft)\b[^.\n]{0,20}\b(?:prs?|pull requests?)|(?:prs?|pull requests?)\s+(?:title|desc\w*|body|summary))\b/i;

export function lastUserText(messages: readonly Message[]): string {
	const content = messages.filter((message) => message.role === "user").at(-1)?.content ?? "";
	if (typeof content === "string") return content;
	return content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
}

export function isPrTask(messages: readonly Message[]): boolean {
	return PR_TASK.test(lastUserText(messages));
}

/** Whether a successful edit or write happened since the last user message. */
export function editedThisTurn(messages: readonly Message[]): boolean {
	const lastUser = messages.findLastIndex((message) => message.role === "user");
	return messages
		.slice(lastUser + 1)
		.some((message) => message.role === "toolResult" && EDIT_TOOLS.has(message.toolName) && !message.isError);
}

/** Number of distinct files the conversation has touched. */
export function touchedFiles(messages: readonly Message[]): number | undefined {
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
