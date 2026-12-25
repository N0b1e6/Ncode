/**
 * 工具输出落盘：超长 tool_result 写工作区文件，上下文只留头尾预览 + 路径指针。
 * pi worker 走 tool_result 事件改写 content；claude worker 走 PostToolUse hook 的 updatedToolOutput。
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** workers.offload_bytes 缺省阈值（字符数） */
export const DEFAULT_OFFLOAD_BYTES = 16 * 1024;
/** 预览保留头/尾字符数 */
const PREVIEW_HEAD_CHARS = 4 * 1024;
const PREVIEW_TAIL_CHARS = 2 * 1024;
/** 预览头尾+指针本身占 ~6KB，低于此量级不落盘（省不回上下文） */
const MIN_OFFLOAD_CHARS = PREVIEW_HEAD_CHARS + PREVIEW_TAIL_CHARS + 1024;
/** 工作区内的落盘目录 */
export const OFFLOAD_DIR = ".ncode-offload";

export interface OffloadOptions {
	/** 工作区 cwd */
	dir: string;
	/** 阈值（字符数），<=0 关闭 */
	limit: number;
	tool?: string;
	id?: string;
}

export interface OffloadResult {
	/** 进入上下文的预览文本（头 + 指针 + 尾） */
	text: string;
	/** 全量输出落盘路径 */
	path: string;
}

/** 配置值 → 阈值：缺省/非法值回退默认，0 表示关闭 */
export function resolveOffloadBytes(configured?: number): number {
	if (configured === undefined || !Number.isFinite(configured) || configured < 0) return DEFAULT_OFFLOAD_BYTES;
	return configured;
}

/** 超阈值时全文落盘并返回预览；未超返回 undefined（调用方保持原文） */
export function offloadToolText(text: string, opts: OffloadOptions): OffloadResult | undefined {
	if (opts.limit <= 0 || text.length <= opts.limit || text.length <= MIN_OFFLOAD_CHARS) return undefined;
	const safe = (s: string | undefined, fallback: string) =>
		(s ?? "").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/\.{2,}/g, "_").slice(0, 80) || fallback;
	const dir = join(opts.dir, OFFLOAD_DIR);
	mkdirSync(dir, { recursive: true });
	const path = join(dir, `${safe(opts.tool, "tool")}-${safe(opts.id, String(Date.now()))}.txt`);
	writeFileSync(path, text, "utf8");
	const lines = text.split("\n").length;
	const head = text.slice(0, PREVIEW_HEAD_CHARS);
	const tail = text.slice(-PREVIEW_TAIL_CHARS);
	return {
		text: `${head}\n...[ncode 输出已落盘：共 ${text.length} 字符 / ${lines} 行，全文在 ${path}（用 grep/sed/head 或 Read 按路径取回）]...\n${tail}`,
		path,
	};
}
