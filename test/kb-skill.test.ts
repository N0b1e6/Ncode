import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("ncode-kb skill：Python 脚本优先 + JSONL 行级打分", () => {
	const dir = mkdtempSync(join(tmpdir(), "ncode-kb-skill-"));
	try {
		mkdirSync(join(dir, "docs"));
		mkdirSync(join(dir, "scripts"));
		mkdirSync(join(dir, "poc"));
		writeFileSync(
			join(dir, "docs", "thinkphp.md"),
			"thinkphp ".repeat(10),
		);
		writeFileSync(join(dir, "scripts", "thinkphp_rce.py"), "print('thinkphp rce')\n");
		writeFileSync(
			join(dir, "poc", "engine-pocs.jsonl"),
			'{"name":"other","body":"unrelated"}\n{"name":"thinkphp","body":"thinkphp rce poc"}\n',
		);
		const r = spawnSync(
			"python3",
			[join("bin", "claude-skills", "ncode-kb", "kb.py"), "thinkphp", "20"],
			{ encoding: "utf8", env: { ...process.env, NCODE_KB_DIRS: dir } },
		);
		assert.equal(r.status, 0, r.stderr);
		const out = r.stdout;
		assert.match(out, /【第一梯队·Python 脚本】/);
		const pyIdx = out.indexOf("thinkphp_rce.py");
		const mdIdx = out.indexOf("thinkphp.md");
		assert.ok(pyIdx >= 0 && mdIdx > pyIdx, "Python 脚本应排在文档之前");
		const jsonl = out.split("\n").find((line) => line.includes("engine-pocs.jsonl"));
		assert.ok(jsonl, "JSONL 应命中");
		assert.match(jsonl!, /thinkphp rce poc/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("ncode-kb skill：排除词库/元数据目录 + README 降权 + 多词全命中优先", () => {
	const dir = mkdtempSync(join(tmpdir(), "ncode-kb-filter-"));
	try {
		mkdirSync(join(dir, "url"), { recursive: true });
		mkdirSync(join(dir, "api-wordlist"), { recursive: true });
		mkdirSync(join(dir, "dict"), { recursive: true });
		mkdirSync(join(dir, ".github"), { recursive: true });
		mkdirSync(join(dir, "nday", "Awesome-POC"), { recursive: true });
		mkdirSync(join(dir, "nday", "技法"), { recursive: true });
		// 噪音文件：字典与仓库元数据（应彻底排除）
		writeFileSync(join(dir, "url", "DirBuster-2007.txt"), "bottle\nsimpletemplate\nssti\n".repeat(30));
		writeFileSync(join(dir, "api-wordlist", "seclists-common.txt"), "bottle\nsimpletemplate\nssti\n".repeat(30));
		writeFileSync(join(dir, "dict", "rockyou.txt"), "bottle\nsimpletemplate\nssti\n".repeat(30));
		writeFileSync(join(dir, ".github", "ci.yml"), "bottle simpletemplate ssti\n");
		writeFileSync(join(dir, "CODE_OF_CONDUCT.md"), "bottle simpletemplate ssti\n");
		// 目录汇总 README（词频极高但应被降权）
		writeFileSync(join(dir, "nday", "Awesome-POC", "README.md"), "bottle simpletemplate ssti ".repeat(20));
		// 仅命中单峰词的文件
		writeFileSync(join(dir, "nday", "技法", "single-only.md"), "ssti ".repeat(25));
		// 真实全命中文档
		writeFileSync(join(dir, "nday", "技法", "bottle-ssti.md"), "Bottle SimpleTemplate SSTI payload guide\n");

		const r = spawnSync(
			"python3",
			[join("bin", "claude-skills", "ncode-kb", "kb.py"), "bottle simpletemplate ssti", "20"],
			{ encoding: "utf8", env: { ...process.env, NCODE_KB_DIRS: dir } },
		);
		assert.equal(r.status, 0, r.stderr);
		const out = r.stdout;
		assert.doesNotMatch(out, /DirBuster-2007\.txt/, "url/ 字典不得命中");
		assert.doesNotMatch(out, /seclists-common\.txt/, "api-wordlist/ 字典不得命中");
		assert.doesNotMatch(out, /rockyou\.txt/, "dict/ 字典不得命中");
		assert.doesNotMatch(out, /\.github/, ".github 元数据不得命中");
		assert.doesNotMatch(out, /CODE_OF_CONDUCT\.md/, "CODE_OF_CONDUCT.md 不得命中");
		const realIdx = out.indexOf("bottle-ssti.md");
		const readmeIdx = out.indexOf("README.md");
		const singleIdx = out.indexOf("single-only.md");
		assert.ok(realIdx >= 0, "真实文档应命中");
		assert.ok(readmeIdx > realIdx, "真实文档应排在汇总 README.md 之前");
		assert.ok(singleIdx > realIdx, "多词全命中文档应排在单词高频文档之前");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
