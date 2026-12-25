import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBriefText, appendBriefText } from "../extension/tools/brief.ts";
import { makeSubagentTools } from "../extension/tools/subagent.ts";
import { Store, type WorkerTaskWithAsset } from "../extension/store.ts";
import {
	clearWorkerSession,
	ensureWorkerWorkspace,
	readWorkerSession,
	writeWorkerSession,
} from "../extension/workspace.ts";

function fakeTask(id: number, assetId: number, runId: number): WorkerTaskWithAsset {
	return { id, asset_id: assetId, run_id: runId } as WorkerTaskWithAsset;
}

function getTool(tools: ReturnType<typeof makeSubagentTools>, name: string) {
	const found = tools.find((t) => t.name === name);
	assert.ok(found, `应注册工具 ${name}`);
	return found!;
}

test("clearWorkerSession：清理会话标识但保留工作区产物，pi/claude 下轮均起全新会话", () => {
	const dir = mkdtempSync(join(tmpdir(), "ncode-pivot-ws-"));
	try {
		// 1. pi 后端：重置后 ensureWorkerWorkspace 应生成全新 UUID
		const firstPi = ensureWorkerWorkspace({
			projectDir: dir,
			task: fakeTask(1, 10, 1),
			parallel: false,
			backend: "pi",
		});
		const oldPiSession = firstPi.resume;
		assert.ok(oldPiSession);
		const artifact = join(firstPi.dir, "poc_draft.py");
		writeFileSync(artifact, "print('keep me')\n", "utf8");

		const clearedPi = clearWorkerSession(dir, 1, 10);
		assert.equal(clearedPi.cleared, true);
		assert.equal(readWorkerSession(firstPi.dir), undefined);
		assert.equal(existsSync(artifact), true, "工作区脚本文件必须保留");

		const nextPi = ensureWorkerWorkspace({
			projectDir: dir,
			task: fakeTask(2, 10, 1),
			parallel: false,
			backend: "pi",
		});
		assert.ok(nextPi.resume);
		assert.notEqual(nextPi.resume, oldPiSession, "重置后 pi 必须生成新 session UUID");
		assert.equal(readFileSync(artifact, "utf8"), "print('keep me')\n");

		// 2. claude 后端：模拟已落盘 session_id，重置后 resume 变回 undefined
		const firstClaude = ensureWorkerWorkspace({
			projectDir: dir,
			task: fakeTask(3, 20, 1),
			parallel: false,
			backend: "claude",
		});
		writeWorkerSession(firstClaude.dir, "claude-sess-old-123", "claude");
		assert.equal(readWorkerSession(firstClaude.dir, "claude"), "claude-sess-old-123");

		const clearedClaude = clearWorkerSession(dir, 1, 20);
		assert.equal(clearedClaude.cleared, true);
		const nextClaude = ensureWorkerWorkspace({
			projectDir: dir,
			task: fakeTask(4, 20, 1),
			parallel: false,
			backend: "claude",
		});
		assert.equal(nextClaude.resume, undefined, "重置后 claude 下轮不得携带旧 resume");

		// 3. 重复清理幂等
		assert.equal(clearWorkerSession(dir, 1, 20).cleared, false);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("worker_pivot：参数校验、清会话、追加 brief 事实且允许 worker_next(claimed) 后调用", async () => {
	const dir = mkdtempSync(join(tmpdir(), "ncode-pivot-tool-"));
	let store: Store | undefined;
	try {
		store = new Store(dir);
		const runId = store.getOrCreateDefaultRun();
		const added = store.addAssets(runId, [{ asset_key: "web-portal-01", description: "Portal Test", source: "manual" }]);
		const assetId = added.ids[0];
		store.updateAssets(runId, { ids: [assetId] }, { status: "queued" });

		// 预置已有 brief 事实与旧会话、工作区文件
		appendBriefText(dir, assetId, "## 已验证事实\n1. [10:00] 首页开放登录框（证据：GET /login 200）");
		const ws = ensureWorkerWorkspace({
			projectDir: dir,
			task: fakeTask(1, assetId, runId),
			parallel: false,
			backend: "claude",
		});
		writeWorkerSession(ws.dir, "sess-stuck-999", "claude");
		writeFileSync(join(ws.dir, "notes.txt"), "keep-workspace-file", "utf8");

		const tools = makeSubagentTools({ config: {}, scope: {}, store });
		const pivot = getTool(tools, "worker_pivot");
		const next = getTool(tools, "worker_next");
		const release = getTool(tools, "worker_release");

		// 1. 错误边界：无效 asset_id、空 exhausted_paths、不存在的资产
		const badId = await pivot.execute("p1", { asset_id: 0, exhausted_paths: "x" }, undefined, undefined, {} as never);
		assert.equal(badId.isError, true);

		const badEmpty = await pivot.execute(
			"p2",
			{ asset_id: assetId, exhausted_paths: "   " },
			undefined,
			undefined,
			{} as never,
		);
		assert.equal(badEmpty.isError, true);

		const badMissing = await pivot.execute(
			"p3",
			{ asset_id: 99999, exhausted_paths: "/api/login SQLi 无果" },
			undefined,
			undefined,
			{} as never,
		);
		assert.equal(badMissing.isError, true);

		// 2. 边界：主代理已 worker_next() 领取（state=claimed，进程未启动）时，允许调用 worker_pivot！
		// 同时校验：第 1 轮不输出换面核查提示，第 2 轮输出 worker_pivot 换面核查提示
		const claimRes = await next.execute("n1", {}, undefined, undefined, {} as never);
		assert.equal(claimRes.isError, undefined, JSON.stringify(claimRes.content));
		const claimText1 = (claimRes.content as { text: string }[])[0].text;
		assert.doesNotMatch(claimText1, /换面核查/, "第 1 轮不应输出换面核查提示");
		const dispatchId = (claimRes.structuredContent as { dispatch_id: string }).dispatch_id;
		const task1Id = (claimRes.structuredContent as { task: { id: number } }).task.id;
		assert.ok(dispatchId);

		// 模拟第 1 轮以 round_done 结束并重新领取第 2 轮，验证第 2 轮返回包含 worker_pivot 核查提示
		store.finishWorkerTask(task1Id, dispatchId, "round_done");
		const claimRes2 = await next.execute("n1b", {}, undefined, undefined, {} as never);
		assert.equal(claimRes2.isError, undefined, JSON.stringify(claimRes2.content));
		const claimText2 = (claimRes2.content as { text: string }[])[0].text;
		assert.match(claimText2, /换面核查（第 2 轮）/);
		assert.match(claimText2, new RegExp(`worker_pivot\\(asset_id:${assetId}`));
		const dispatchId2 = (claimRes2.structuredContent as { dispatch_id: string }).dispatch_id;

		const okRes = await pivot.execute(
			"p4",
			{ asset_id: assetId, exhausted_paths: "POST /login 常规路径与字典前两档均返回 401" },
			undefined,
			undefined,
			{} as never,
		);
		assert.equal(okRes.isError, undefined);
		const sc = okRes.structuredContent as { session_cleared: boolean; asset_id: number };
		assert.equal(sc.asset_id, assetId);
		assert.equal(sc.session_cleared, true);

		// 验证旧 session 已清、工作区文件仍在、brief 原事实保留且追加了换面记录
		assert.equal(readWorkerSession(ws.dir, "claude"), undefined);
		assert.equal(readFileSync(join(ws.dir, "notes.txt"), "utf8"), "keep-workspace-file");
		const brief = readBriefText(dir, assetId) ?? "";
		assert.match(brief, /首页开放登录框/, "原有已验证事实必须保留");
		assert.match(brief, /会话重置\/换面/);
		assert.match(brief, /POST \/login 常规路径与字典前两档均返回 401/);
		assert.match(brief, /禁止重复上述已试无果路径/);

		// 释放 claimed 任务清理状态
		await release.execute("r1", { dispatch_id: dispatchId2 }, undefined, undefined, {} as never);
	} finally {
		try {
			(store as unknown as { close?: () => void })?.close?.();
		} catch {}
		try {
			rmSync(dir, { recursive: true, force: true });
		} catch {}
	}
});

test("worker_pivot：活跃运行中 worker 进程未结束时拒绝重置，且 bin/AGENTS.md 符合禁词约束", async () => {
	const dir = mkdtempSync(join(tmpdir(), "ncode-pivot-live-"));
	let store: Store | undefined;
	try {
		// 1. 校验 bin/AGENTS.md 与 prompts/reference/tools.md 包含 worker_pivot 且无违禁词/平台耦合词
		const binAgents = readFileSync("bin/AGENTS.md", "utf8");
		const toolsRef = readFileSync("prompts/reference/tools.md", "utf8");
		const banned = /机制不强制|预算靠纪律|自行判断|自行决定|deadline_at|比如|例如|如：|诸如/;
		const platformBound =
			/TSec|BENCHMARK_TOKEN|BENCHMARK_BASE_URL|unique_code|flag_count|correct_flag_count|container_status|container_addr|is_completed|openapi\/v1\/challenges/;
		assert.match(binAgents, /worker_pivot/);
		assert.doesNotMatch(binAgents, banned);
		assert.doesNotMatch(binAgents, platformBound);
		assert.match(toolsRef, /worker_pivot/);

		// 2. 启动一个假 RPC worker 进程保持存活，验证 worker_pivot 拒绝清理正在运行中的资产会话
		const fakeRpcScript = join(dir, "fake-rpc.mjs");
		writeFileSync(
			fakeRpcScript,
			`import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  try {
    const m = JSON.parse(line);
    if (m.id) process.stdout.write(JSON.stringify({ id: m.id, type: "response", command: m.type, success: true }) + "\\n");
  } catch {}
});
setInterval(() => {}, 1000);
`,
			"utf8",
		);

		store = new Store(dir);
		const runId = store.getOrCreateDefaultRun();
		const added = store.addAssets(runId, [{ asset_key: "web-live-01", description: "Live Test", source: "manual" }]);
		const assetId = added.ids[0];
		store.updateAssets(runId, { ids: [assetId] }, { status: "queued" });

		const tools = makeSubagentTools({
			config: { workers: { backend: "pi", command: process.execPath, args: [fakeRpcScript] } },
			scope: {},
			store,
		});
		const next = getTool(tools, "worker_next");
		const dispatch = getTool(tools, "subagent_dispatch");
		const pivot = getTool(tools, "worker_pivot");
		const kill = getTool(tools, "subagent_kill");

		const claim = await next.execute("n2", {}, undefined, undefined, {} as never);
		const dispatchId = (claim.structuredContent as { dispatch_id: string }).dispatch_id;
		const dispRes = await dispatch.execute(
			"d2",
			{ dispatch_id: dispatchId, order: "【资产】web-live-01\n【地址】按标识取\n【已验证事实】无\n【结束】收尾" },
			undefined,
			undefined,
			{} as never,
		);
		assert.equal(dispRes.isError, undefined, JSON.stringify(dispRes.content));

		// 进程存活期间调 worker_pivot 必须拒绝
		const blocked = await pivot.execute(
			"p5",
			{ asset_id: assetId, exhausted_paths: "/admin 403" },
			undefined,
			undefined,
			{} as never,
		);
		assert.equal(blocked.isError, true, "有存活 worker 进程时必须拒绝重置");
		assert.match((blocked.content as { text: string }[])[0].text, /仍有运行中的 worker/);

		// kill 后进程退出，再次调用 worker_pivot 应放行成功
		await kill.execute("k2", { worker_id: dispatchId }, undefined, undefined, {} as never);
		const afterKill = await pivot.execute(
			"p6",
			{ asset_id: assetId, exhausted_paths: "/admin 403" },
			undefined,
			undefined,
			{} as never,
		);
		assert.equal(afterKill.isError, undefined, "worker 终止后应允许换面重置");
	} finally {
		try {
			(store as unknown as { close?: () => void })?.close?.();
		} catch {}
		try {
			rmSync(dir, { recursive: true, force: true });
		} catch {}
	}
});
