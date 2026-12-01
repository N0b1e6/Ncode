import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { getNcodePrompts } from "../extension/prompt.ts";

const BANNED = /机制不强制|预算靠纪律|自行判断|自行决定|deadline_at|比如|例如|如：|诸如/;

test("提示词体系：benchmark 轮次机制、计时与字典顺序完整且无放水措辞", () => {
	const p = getNcodePrompts("benchmark");
	for (const content of [p.main, p.worker, p.agents]) assert.doesNotMatch(content, BANNED);
	assert.match(p.main, /调度节奏由主代理掌握/);
	assert.match(p.main, /默认解题时间 60 分钟/);
	assert.match(p.main, /额外时长/);
	assert.match(p.main, /协商让位|让位/);
	assert.match(p.main, /前 30 分钟/);
	assert.match(p.main, /worker_next/);
	assert.match(p.main, /subagent_dispatch/);
	assert.match(p.main, /rockyou\.txt/);
	assert.match(p.main, /10k-most-common\.txt/);
	assert.match(p.main, /100k-most-used-passwords-NCSC\.txt/);
	assert.match(p.worker, /攻坚纪律/);
	assert.match(p.worker, /默认解题时间 60 分钟/);
	assert.match(p.worker, /禁止跳过社工字典/);
	assert.match(p.agents, /领取字段/);
	assert.match(p.agents, /前 30 分钟/);
	assert.match(p.agents, /领取满 45 分钟/);
	assert.ok(p.agentsPath.endsWith("AGENTS.md"));
});

test("平台提示词独立：main/worker/AGENTS 不绑定具体测评平台", () => {
	const p = getNcodePrompts("benchmark");
	const platformBound =
		/TSec|BENCHMARK_TOKEN|BENCHMARK_BASE_URL|unique_code|flag_count|correct_flag_count|container_status|container_addr|is_completed|openapi\/v1\/challenges/;
	for (const content of [p.main, p.worker, p.agents]) assert.doesNotMatch(content, platformBound);
	assert.match(p.main, /ncode-briefs\/platform-/);
	assert.match(p.agents, /ncode-briefs\/platform-/);
	assert.equal(existsSync("prompts/benchmark/platform.md"), false);
	assert.equal(existsSync("docker/platform_prompt.md"), true);
	assert.match(readFileSync("docker/platform_prompt.md", "utf8"), /openapi\/v1\/challenges/);
});

test("提示词体系：real 出洞即止、含轮次机制且不混入跑分概念", () => {
	const p = getNcodePrompts("real");
	for (const content of [p.main, p.worker, p.agents]) assert.doesNotMatch(content, BANNED);
	assert.match(p.main, /调度节奏由主代理掌握/);
	assert.match(p.main, /前 30 分钟/);
	assert.match(p.main, /默认用时 60 分钟/);
	assert.match(p.main, /额外时长/);
	assert.match(p.main, /出洞即止/);
	assert.match(p.worker, /出洞即止/);
	assert.match(p.worker, /攻坚纪律/);
	assert.match(p.worker, /默认用时 60 分钟/);
	assert.match(p.agents, /3\.4 在线爆破字典顺序/);
	for (const content of [p.main, p.worker, p.agents]) {
		assert.doesNotMatch(content, /TSec|跑分|flag|解题/);
	}
});

test("提示词分离：agentsWorker 加载 AGENTS-worker.md，缺省回退 AGENTS.md", () => {
	const bench = getNcodePrompts("benchmark");
	assert.ok(bench.agentsWorkerPath.endsWith("AGENTS-worker.md"), "benchmark 应找到 AGENTS-worker.md");
	assert.notEqual(bench.agentsWorker, bench.agents, "worker 变体应与主文档不同");
	assert.match(bench.agentsWorker, /执行与落库|执行与落库/);
	assert.doesNotMatch(bench.agentsWorker, /subagent_wait\(wait_s/, "worker 文档不含主代理调度职责");
	assert.doesNotMatch(bench.agentsWorker, BANNED);
	const real = getNcodePrompts("real");
	assert.equal(real.agentsWorkerPath, real.agentsPath, "real 无 worker 文档时回退 AGENTS.md");
});
