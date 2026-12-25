/**
 * 工具输出落盘：超长 tool_result 写工作区文件、只回头尾预览 + 路径指针。
 * 覆盖纯函数（阈值/关闭/预览格式/文件名消毒）与 ClaudeWorker PostToolUse 钩子改写。
 */

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ClaudeWorker } from "../extension/claude-worker.ts";
import type { WorkerTaskWithAsset } from "../extension/store.ts";
import {
	DEFAULT_OFFLOAD_BYTES,
	OFFLOAD_DIR,
	offloadToolText,
	resolveOffloadBytes,
} from "../extension/tool-offload.ts";

const TASK = {
	id: 7,
	asset_id: 3,
	run_id: 2,
	round: 1,
	asset_key: "host-10-0-0-3",
	started_at: "2026-12-14 00:00:00",
} as unknown as WorkerTaskWithAsset;

test("offloadToolText：未超阈值不落盘，超阈值写全文并返回头尾预览", () => {
	const dir = mkdtempSync(join(tmpdir(), "ncode-offload-"));
	try {
		assert.equal(offloadToolText("x".repeat(100), { dir, limit: 100, tool: "Bash", id: "t1" }), undefined);
		assert.equal(offloadToolText("x".repeat(5000), { dir, limit: 100 }), undefined, "低于预览头尾开销不落盘");
		assert.equal(existsSync(join(dir, OFFLOAD_DIR)), false, "未落盘时不应创建目录");

		const text = `${"H".repeat(10000)}MIDDLE_MARKER${"T".repeat(10000)}END_MARKER`;
		const off = offloadToolText(text, { dir, limit: 1000, tool: "Bash", id: "t1" });
		assert.ok(off, "超阈值应落盘");
		assert.equal(readFileSync(off!.path, "utf8"), text, "落盘必须是全文");
		assert.ok(off!.path.startsWith(join(dir, OFFLOAD_DIR)), "文件应在工作区 .ncode-offload/ 下");
		assert.ok(off!.text.includes("ncode 输出已落盘"), "预览需带落盘指针");
		assert.ok(off!.text.includes(off!.path), "预览需带文件绝对路径");
		assert.ok(off!.text.startsWith("H".repeat(100)), "预览保留头部");
		assert.ok(off!.text.endsWith("END_MARKER"), "预览保留尾部");
		assert.ok(off!.text.length < text.length, "预览必须短于原文");
		assert.ok(!off!.text.includes("MIDDLE_MARKER"), "中段不进入上下文");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("offloadToolText：0 关闭；非法配置回退默认；工具名消毒防路径穿越", () => {
	assert.equal(offloadToolText("x".repeat(50000), { dir: tmpdir(), limit: 0 }), undefined, "0=关闭");
	assert.equal(resolveOffloadBytes(undefined), DEFAULT_OFFLOAD_BYTES);
	assert.equal(resolveOffloadBytes(Number.NaN), DEFAULT_OFFLOAD_BYTES);
	assert.equal(resolveOffloadBytes(-1), DEFAULT_OFFLOAD_BYTES);
	assert.equal(resolveOffloadBytes(0), 0);
	assert.equal(resolveOffloadBytes(500), 500);

	const dir = mkdtempSync(join(tmpdir(), "ncode-offload-"));
	try {
		const off = offloadToolText("y".repeat(20000), { dir, limit: 1000, tool: "../evil/tool", id: "a/b\\c" });
		assert.ok(off);
		assert.ok(off!.path.startsWith(join(dir, OFFLOAD_DIR)), "消毒后文件不得逃出落盘目录");
		assert.equal(off!.path.includes(".."), false);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("ClaudeWorker PostToolUse 钩子：超长输出改写 updatedToolOutput，短输出原样", async () => {
	const dir = mkdtempSync(join(tmpdir(), "ncode-offload-hook-"));
	let queriedOptions: any;
	const fakeQuery = (params: any) => {
		queriedOptions = params.options;
		const out: any[] = [{ type: "system", subtype: "init" }];
		return {
			[Symbol.asyncIterator]() {
				return this;
			},
			async next() {
				if (out.length) return { value: out.shift(), done: false };
				return { value: undefined, done: true };
			},
			async return() {
				return { value: undefined, done: true };
			},
			async interrupt() {},
		};
	};
	const worker = new ClaudeWorker({
		id: "w-offload",
		cwd: dir,
		task: TASK,
		executable: process.execPath,
		offloadBytes: 1000,
		loadSdk: async () => ({ query: fakeQuery }) as any,
		onEvent: () => {},
		onExit: () => {},
		onTaskEnd: () => {},
	});
	try {
		await worker.start();
		const postHook = queriedOptions.hooks.PostToolUse[0].hooks[0];
		const call = (input: Record<string, unknown>) =>
			postHook(input, String(input.tool_use_id ?? "t"), { signal: new AbortController().signal });

		const small = await call({
			hook_event_name: "PostToolUse",
			tool_name: "Bash",
			tool_input: { command: "id" },
			tool_response: { stdout: "uid=0", stderr: "" },
			tool_use_id: "t-small",
		});
		assert.equal(small.hookSpecificOutput, undefined, "短输出不触发改写");

		const big = `${"A".repeat(20000)}BIG_TAIL_MARKER`;
		const res = await call({
			hook_event_name: "PostToolUse",
			tool_name: "Bash",
			tool_input: { command: "nmap -p- target" },
			tool_response: { stdout: big, stderr: "", interrupted: false, isImage: false },
			tool_use_id: "t-big",
		});
		assert.equal(res.hookSpecificOutput?.hookEventName, "PostToolUse");
		// updatedToolOutput 必须与工具输出同 shape（CLI 会做 shape 校验，string 会被丢弃回退原文）
		const out = res.hookSpecificOutput?.updatedToolOutput as { stdout?: string; stderr?: string };
		assert.equal(typeof out?.stdout, "string", "必须返回 updatedToolOutput.stdout");
		assert.ok(String(out?.stdout).includes("ncode 输出已落盘"), "预览需带落盘指针");
		assert.ok(String(out?.stdout).endsWith("BIG_TAIL_MARKER"), "预览保留尾部");
		assert.ok(String(out?.stdout).length < big.length, "改写后必须短于原文");
		assert.equal(out?.stderr, "");
		const file = join(dir, OFFLOAD_DIR, "Bash-t-big.txt");
		assert.equal(readFileSync(file, "utf8"), big, "落盘为原始 stdout 全文");

		// CLI 自带大输出持久化：stdout 只有前 30000 且带 persistedOutputPath → 应读全文文件落盘并去掉 persisted 字段
		const fullFile = join(dir, "cli-persisted.txt");
		const fullText = `${"B".repeat(25000)}PERSISTED_END`;
		writeFileSync(fullFile, fullText);
		const res2 = await call({
			hook_event_name: "PostToolUse",
			tool_name: "PowerShell",
			tool_input: { command: "dir" },
			tool_response: {
				stdout: "B".repeat(30000),
				stderr: "",
				interrupted: false,
				isImage: false,
				persistedOutputPath: fullFile,
				persistedOutputSize: fullText.length,
			},
			tool_use_id: "t-persisted",
		});
		const out2 = res2.hookSpecificOutput?.updatedToolOutput as Record<string, unknown>;
		assert.ok(String(out2?.stdout).includes("ncode 输出已落盘"), "需按全文生成预览");
		assert.equal("persistedOutputPath" in out2, false, "必须去掉 persistedOutputPath，否则 CLI 仍走自带包装");
		assert.equal("persistedOutputSize" in out2, false);
		const file2 = join(dir, OFFLOAD_DIR, "PowerShell-t-persisted.txt");
		assert.equal(readFileSync(file2, "utf8"), fullText, "落盘应为 persistedOutputPath 的全文");

		const fail = await call({
			hook_event_name: "PostToolUseFailure",
			tool_name: "Bash",
			tool_input: { command: "nope" },
			error: "x".repeat(20000),
			tool_use_id: "t-fail",
		});
		assert.equal(fail.hookSpecificOutput, undefined, "失败事件不改写");
	} finally {
		worker.killSync();
		rmSync(dir, { recursive: true, force: true });
	}
});
