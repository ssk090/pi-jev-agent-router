import assert from "node:assert/strict";
import { test } from "node:test";
import { detectComplexity } from "../tiers.ts";

test("task type maps to tiers", () => {
	assert.equal(detectComplexity({ taskType: "small" }), "low");
	assert.equal(detectComplexity({ taskType: "ordinary" }), "medium");
	assert.equal(detectComplexity({ taskType: "complex" }), "high");
});

test("file count maps to tiers", () => {
	assert.equal(detectComplexity({ fileCount: 1 }), "low");
	assert.equal(detectComplexity({ fileCount: 2 }), "medium");
	assert.equal(detectComplexity({ fileCount: 5 }), "high");
});

test("highest signal wins and unknown task is medium", () => {
	assert.equal(detectComplexity({ fileCount: 2, taskType: "complex" }), "high");
	assert.equal(detectComplexity({ taskType: "typo" }), "medium");
});
