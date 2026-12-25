/**
 * kb：知识库全文查询（rg 优先，内置索引回退）。
 * 目录解析链见 knowledge.ts：config.knowledge_dirs → 项目 knowledge/<kind> → exe 旁挂 knowledge/<kind>。
 * 未命中提示 ghsearch 互联网检索。
 */

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Type } from "@sinclair/typebox";
import { type NcodeConfig, projectDir } from "../config.ts";
import { resolveKnowledgeDirs, resolveKnowledgeRoots } from "../knowledge.ts";
import type { ToolDefinition } from "../pi-types.ts";

export interface KbDeps {
	config: NcodeConfig;
}

interface KbIndex {
	kind: string;
	dirs: string;
	dirsList: string[];
	files: { path: string; name: string }[];
}

const indexes = new Map<string, KbIndex>();
let rgPath: string | null | undefined;

/** rg 查找顺序：环境变量 → 源码 tools/sidecar → 运行包同目录/旁挂 → PATH */
function resolveRg(): string | null {
	if (rgPath !== undefined) return rgPath;
	const name = process.platform === "win32" ? "rg.exe" : "rg";
	const candidates = [
		process.env.NCODE_RG,
		join(projectDir(), "tools", "sidecar", name),
		join(dirname(process.execPath), "tools", "sidecar", name),
		join(dirname(process.execPath), name),
	].filter((p): p is string => Boolean(p));
	for (const p of candidates) {
		if (existsSync(p)) {
			rgPath = p;
			return p;
		}
	}
	const probe = spawnSync(name, ["--version"], { encoding: "utf8", windowsHide: true, timeout: 2000 });
	rgPath = probe.status === 0 ? name : null;
	return rgPath;
}

/** 兜底索引认的文本后缀（rg 不可用时才用到；与 rg 的实际覆盖面尽量对齐） */
const KB_TEXT_FILE_RE =
	/\.(md|markdown|mdx|txt|json|jsonl|ya?ml|toml|py|go|sh|bash|zsh|ps1|bat|cmd|xml|html?|xhtml|js|mjs|cjs|jsx|tsx?|php|phtml|conf|cfg|ini|properties|csv|tsv|sql|java|kt|scala|groovy|c|h|cc|cpp|cxx|hpp|hh|rs|cs|rb|pl|lua|r|swift|vb|asm|s|diff|patch|jsp|jspx|aspx?|ashx|vue|svelte|css|scss|sass|less|feature|cmake|ftl|dockerfile|dist|snap|log|env)$/i;
/** 元数据/依赖/词库目录不索引（.svn-base 等不是知识资产） */
const KB_SKIP_DIRS = new Set([".git", ".svn", "node_modules", ".github", ".review-bot", "api-wordlist", "url", "dict", "__pycache__"]);
/** 仓库元数据文件不索引（小写比对） */
const KB_SKIP_NAMES = new Set([
	"code_of_conduct.md",
	"contributing.md",
	"license",
	"license.md",
	".yamllint",
	".pre-commit-config.yml",
	".nuclei-ignore",
	".gitignore",
	".gitattributes",
	"templates-stats.json",
	"templates-stats.md",
	"templates-checksum.txt",
]);
/** 目录概览文件降权，不压过真实命中文档 */
const KB_SUMMARY_NAMES = new Set(["readme.md", "index.md"]);

/** rg/grep 结果二次过滤：命中排除目录或元数据文件的路径直接丢弃 */
function kbPathExcluded(p: string): boolean {
	const parts = p.toLowerCase().replace(/\\/g, "/").split("/");
	if (parts.slice(0, -1).some((s) => KB_SKIP_DIRS.has(s))) return true;
	return KB_SKIP_NAMES.has(parts[parts.length - 1] ?? "");
}

function walk(dir: string, out: { path: string; name: string }[]): void {
	let entries: import("node:fs").Dirent[];
	try {
		entries = readdirSync(dir, { withFileTypes: true });
	} catch {
		return;
	}
	for (const e of entries) {
		const full = join(dir, e.name);
		if (e.isDirectory()) {
			if (!KB_SKIP_DIRS.has(e.name.toLowerCase())) walk(full, out);
		} else if (KB_TEXT_FILE_RE.test(e.name) && !KB_SKIP_NAMES.has(e.name.toLowerCase())) {
			out.push({ path: full, name: e.name });
		}
	}
}

function _getIndex(config: NcodeConfig, kind: string): KbIndex {
	const cached = indexes.get(kind);
	if (cached) return cached;
	const dirsList = resolveKnowledgeDirs(kind, config);
	const files: { path: string; name: string }[] = [];
	for (const d of dirsList) walk(d, files);
	const idx: KbIndex = { kind, dirs: dirsList.join(","), dirsList, files };
	indexes.set(kind, idx);
	return idx;
}

/** 全库索引：knowledge 根下所有子目录一次查完（按目录键缓存，避免切换工作目录读到旧索引） */
function getRootIndex(): KbIndex {
	const dirsList = resolveKnowledgeRoots();
	const cacheKey = `__all__:${dirsList.join("\0")}`;
	const cached = indexes.get(cacheKey);
	if (cached) return cached;
	const files: { path: string; name: string }[] = [];
	for (const d of dirsList) walk(d, files);
	const idx: KbIndex = { kind: "__all__", dirs: dirsList.join(","), dirsList, files };
	indexes.set(cacheKey, idx);
	return idx;
}

/** 查询词分词：空格/逗号/分号/竖线分隔，保留 CVE 号与 php://filter 这类整词 */
function queryTokens(keyword: string): string[] {
	const out: string[] = [];
	for (const t of keyword.toLowerCase().split(/[\s,，、;；|]+/)) {
		if (!t) continue;
		if (t.length >= 2 || /[㐀-鿿]/.test(t)) out.push(t);
	}
	return [...new Set(out)].slice(0, 12);
}

function countOccurrences(haystack: string, needle: string): number {
	let n = 0;
	let i = haystack.indexOf(needle);
	while (i !== -1) {
		n++;
		i = haystack.indexOf(needle, i + needle.length);
	}
	return n;
}

/** 单行/单文件打分：命中 token 越多分越高；标题取首个命中位置附近片段 */
function scoreLine(text: string, name: string, tokens: string[]): { score: number; title?: string } {
	const lower = text.toLowerCase();
	const nameBase = name.replace(/\\/g, "/").split("/").pop() ?? "";
	let distinct = 0;
	let total = 0;
	let first = -1;
	for (const t of tokens) {
		const n = countOccurrences(lower, t);
		if (n > 0) {
			distinct++;
			total += n;
			if (first < 0) first = lower.indexOf(t);
		}
	}
	const nameHitCount = tokens.filter((t) => nameBase.includes(t)).length;
	if (first < 0 && nameHitCount === 0) return { score: 0 };
	const title =
		first >= 0
			? text
					.slice(Math.max(0, first - 100), Math.min(text.length, first + 220))
					.replace(/\s+/g, " ")
					.trim()
			: nameBase;
	let score = distinct * 100 + Math.min(total, 60) + Math.min(nameHitCount * 25, 50);
	if (tokens.length >= 2 && distinct === tokens.length) score += 150;
	if (KB_SUMMARY_NAMES.has(nameBase.toLowerCase())) score = Math.max(1, Math.floor(score * 0.2));
	return { score, title };
}

/** JSONL 按行打分，避免片段落到相邻 POC；其余文件整体打分 */
function scoreFile(path: string, tokens: string[]): { score: number; title?: string } {
	let raw: string;
	try {
		raw = readFileSync(path, "utf8");
	} catch {
		return { score: 0 };
	}
	const name = path.toLowerCase();
	if (name.endsWith(".jsonl")) {
		let best: { score: number; title?: string } = { score: 0 };
		for (const line of raw.split(/\r?\n/)) {
			if (!line) continue;
			const hit = scoreLine(line, name, tokens);
			if (hit.score > best.score) best = hit;
		}
		return best;
	}
	return scoreLine(raw, name, tokens);
}

/** 展示梯队：Python 脚本最前，其余脚本次之，普通文档/数据最后 */
const PY_SUFFIX_RE = /\.py$/i;
const OTHER_SCRIPT_SUFFIX_RE = /\.(java|sh|bash|zsh|pl|rb|go|js|mjs|cjs|ts|php|ps1|sql|ya?ml|jsonl|json)$/i;
const TIER_TITLES = ["【第一梯队·Python 脚本】", "【第二梯队·其它脚本】", "【第三梯队·文档/数据】"];

function tierOf(path: string): number {
	const lower = path.toLowerCase();
	if (PY_SUFFIX_RE.test(lower)) return 0;
	if (OTHER_SCRIPT_SUFFIX_RE.test(lower)) return 1;
	return 2;
}

/** rg 不可用时返回 undefined；成功无命中返回 [] */
function rgFiles(dirs: string[], tokens: string[]): string[] | undefined {
	if (dirs.length === 0 || tokens.length === 0) return [];
	const bin = resolveRg();
	if (!bin) return undefined;
	const args = ["-l", "-i", "-F", "--no-messages", "--no-ignore"];
	for (const d of [".github", ".review-bot", "api-wordlist", "url", "dict", "__pycache__"]) {
		args.push("-g", `!${d}`);
	}
	for (const t of tokens) args.push("-e", t);
	args.push("--", ...dirs);
	const timeoutMs = Math.max(5000, Number(process.env.NCODE_KB_TIMEOUT_MS) || 30000);
	const r = spawnSync(bin, args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024, timeout: timeoutMs, windowsHide: true });
	const out = String(r.stdout ?? "");
	if (r.error && !out) return undefined;
	if (!out && (r.status === null || (r.status !== 0 && r.status !== 1))) return undefined;
	if (r.status === 1 && !out) return [];
	return out
		.split(/\r?\n/)
		.map((s) => s.trim())
		.filter((s) => s && !kbPathExcluded(s));
}

export function makeKbTool(_deps: KbDeps): ToolDefinition {
	return {
		name: "kb_query",
		label: "知识库查询",
		description:
			"查询本地知识库全库（poc/poc-xray/nday/md-docs/cyberspace/fingerprint/tips/scripts 等，自动排除词库目录与仓库元数据，README 降权），关键词按空格分词后全文检索（rg，回退内置索引），多词全命中与文件名匹配优先。" +
			"未命中时用 ghsearch 互联网检索。",
		promptSnippet: "kb_query: 查询本地 POC/漏洞情报/经验笔记知识库",
		parameters: Type.Object({
			keyword: Type.String({ description: "关键词，空格分隔多个词" }),
			limit: Type.Optional(Type.Number({ description: "默认 20" })),
		}),
		async execute(_id, params) {
			const idx = getRootIndex();
			const tokens = queryTokens(String(params.keyword));
			const limit = Math.max(1, Math.min(Number(params.limit ?? 20), 100));
			let scored: { path: string; title?: string; score: number; tier: number }[] = [];
			if (tokens.length > 0 && idx.files.length > 0) {
				const paths = rgFiles(idx.dirsList, tokens);
				const candidates = (paths ?? idx.files.map((f) => f.path)).filter((p) => !kbPathExcluded(p));
				scored = candidates
					.map((p) => ({ path: p, ...scoreFile(p, tokens) }))
					.filter((h) => h.score > 0)
					.map((h) => ({ ...h, tier: tierOf(h.path) }))
					.sort((a, b) => a.tier - b.tier || b.score - a.score);
			}
			const hits: typeof scored = [];
			const lines: string[] = [];
			for (let tier = 0; tier < TIER_TITLES.length; tier++) {
				const group = scored.filter((h) => h.tier === tier).slice(0, limit);
				if (group.length === 0) continue;
				hits.push(...group);
				if (lines.length > 0) lines.push("");
				lines.push(TIER_TITLES[tier]);
				for (const h of group) lines.push(`${h.path}${h.title ? ` — ${h.title}` : ""}`);
			}
			const suffix = hits.length === 0 && idx.files.length > 0 ? "\n本地未命中，可用 ghsearch 检索 GitHub。" : "";
			return {
				content: [
					{
						type: "text",
						text: `命中 ${hits.length} 条（目录 ${idx.dirs || "无"}；每档上限 ${limit}；rg 不可用时回退索引 ${idx.files.length} 文件）\n${lines.join("\n")}${suffix}`,
					},
				],
				details: { count: hits.length, indexed: idx.files.length },
				structuredContent: { hits },
			};
		},
	};
}
