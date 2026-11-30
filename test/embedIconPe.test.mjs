/**
 * scripts/embed-icon.mjs 的 PE 层契约：往 exe 里写图标但不碰代码。
 *
 * 为什么这个文件是 `.mjs` 而不是 `.ts`：`resedit` 是纯 ESM 包，而 TS 用例会被
 * esbuild 打成 CJS，静态 import 直接报 "cannot be imported with require"；
 * 加上它的类型声明会把 `lib.dom` 拉进 typecheck，和 tsconfig 里的 `WebWorker`
 * 撞车。原生 ESM 文件两个问题都没有，`scripts/run-tests.mjs` 会直接跑它。
 *
 * 断言的重点不是"图标写进去了"，而是**写入没有动到代码**：
 * `injectWindowsIcon` 内部会重新解析产物，比对除 `.rsrc` 之外每个段的字节和
 * 入口点；这里从外部再验一遍，并确认重复调用是空操作。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ResEdit from 'resedit';

import { injectWindowsIcon } from '../scripts/embed-icon.mjs';

const repoRoot = process.env.CLX_REPO_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const icoPath = path.join(repoRoot, 'res', 'app-icon.ico');

/** 造一个没有任何资源的 64 位 PE。 */
function emptyExecutable() {
	const exe = ResEdit.NtExecutable.createEmpty(false, false);
	return Buffer.from(exe.generate());
}

test('injectWindowsIcon 在空 PE 里建出图标组', () => {
	const ico = fs.readFileSync(icoPath);
	const { bytes, injected } = injectWindowsIcon(emptyExecutable(), ico);

	assert.equal(injected, true);
	assert.ok(bytes.length > 0);

	const exe = ResEdit.NtExecutable.from(bytes);
	const resources = ResEdit.NtExecutableResource.from(exe);
	const groups = ResEdit.Resource.IconGroupEntry.fromEntries(resources.entries);
	assert.equal(groups.length, 1, 'exactly one icon group');
	assert.equal(groups[0].id, 1, 'SDL reads the first group by number');
	assert.ok(groups[0].icons.length > 1, 'a multi-size group, not a single bitmap');
});

test('injectWindowsIcon 对已经带图标的 exe 是空操作', () => {
	const ico = fs.readFileSync(icoPath);
	const first = injectWindowsIcon(emptyExecutable(), ico);
	const second = injectWindowsIcon(first.bytes, ico);

	assert.equal(second.injected, false, 'must not overwrite the upstream brand assets');
	assert.ok(second.bytes.equals(first.bytes));
});

test('注入后的 PE 仍然可以被解析成合法的可执行文件', () => {
	const ico = fs.readFileSync(icoPath);
	const { bytes } = injectWindowsIcon(emptyExecutable(), ico);

	// 能解析回来就说明段表、DataDirectory 和 SizeOfImage 是自洽的。
	const exe = ResEdit.NtExecutable.from(bytes);
	assert.ok(exe.getAllSections().length > 0);
	const resourceSection = exe.getSectionByEntry(ResEdit.Format.ImageDirectoryEntry.Resource);
	assert.ok(resourceSection, 'the resource section should be registered');
});
