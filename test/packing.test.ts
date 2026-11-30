/**
 * scripts/pack-common.mjs 的归档契约：**可复现**。
 *
 * 清单里的 sha256 是模拟器/语言服务器包的身份（也是缓存目录 `versionKey`
 * 的一部分）。如果同一份输入两次打包得到不同 sha，"重新打包"就变成一件无法
 * 核对的事 —— 谁也说不出新 sha 对应的内容和旧的是不是一样。
 *
 * 这里踩过的两个坑，各有一条用例：
 *
 *   1. `tar -czf` 会把当前时间写进 gzip 头的 mtime 字段。同一秒内打包看不出来，
 *      隔一秒就换一个 sha。改用 `gzip -n`。
 *   2. ustar 头里有文件 mtime / uid / gid / uname / gname。图标嵌入会先
 *      `cpSync` 到临时目录，这些字段于是变成"拷贝发生的时刻"。
 *
 * 因为要驱动真实的 tar/gzip，这是少数需要 spawn 的测试。跑在 node:test 里没
 * 问题：CI 也在 Linux 上，两边都有 tar 和 gzip。
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';

import { createArchive, listEntries } from '../scripts/pack-common.mjs';
import { extract } from '../src/artifact/bundle';

let workDir: string;

before(() => {
	workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clx-pack-test-'));
});

after(() => {
	fs.rmSync(workDir, { recursive: true, force: true });
});

/** 造一个固定内容的小目录树。 */
function makeTree(name: string): string {
	const root = path.join(workDir, name);
	fs.mkdirSync(path.join(root, 'sub'), { recursive: true });
	fs.writeFileSync(path.join(root, 'a.txt'), 'alpha\n');
	fs.writeFileSync(path.join(root, 'sub', 'b.bin'), Buffer.from([1, 2, 3, 4]));
	fs.chmodSync(path.join(root, 'sub', 'b.bin'), 0o755);
	return root;
}

function sha256(file: string): string {
	return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function packOf(root: string, out: string): void {
	createArchive(root, out, listEntries(root));
}

test('同一份输入打包两次，字节完全相同', () => {
	const root = makeTree('repro');
	const first = path.join(workDir, 'first.tar.gz');
	const second = path.join(workDir, 'second.tar.gz');

	packOf(root, first);
	// 中间睡一秒：gzip -n 之前，这个间隔足以让两个 sha 不同
	const start = Date.now();
	while (Date.now() - start < 1100) {
		/* busy wait，避免引入异步 */
	}
	packOf(root, second);

	assert.equal(sha256(first), sha256(second), 'a repack must be byte-identical');
});

test('源文件的 mtime 不影响打包结果', () => {
	const root = makeTree('mtime');
	const first = path.join(workDir, 'mtime-a.tar.gz');
	const second = path.join(workDir, 'mtime-b.tar.gz');

	packOf(root, first);
	// 改掉 mtime，内容不变
	const later = new Date(Date.now() + 3600_000);
	fs.utimesSync(path.join(root, 'a.txt'), later, later);
	packOf(root, second);

	assert.equal(sha256(first), sha256(second), 'mtimes must be normalized away');
});

test('归档仍能被扩展自己的解压逻辑读出，且保留可执行位', () => {
	const root = makeTree('roundtrip');
	const archive = path.join(workDir, 'roundtrip.tar.gz');
	packOf(root, archive);

	const dest = path.join(workDir, 'roundtrip-out');
	extract(archive, dest);

	assert.equal(fs.readFileSync(path.join(dest, 'a.txt'), 'utf8'), 'alpha\n');
	const mode = fs.statSync(path.join(dest, 'sub', 'b.bin')).mode & 0o777;
	assert.equal(mode & 0o111, 0o111, `expected executable bits, got ${mode.toString(8)}`);
});

test('归档里不带用户名（tar 的 uname/gname 被清空）', () => {
	const root = makeTree('identity');
	const archive = path.join(workDir, 'identity.tar.gz');
	packOf(root, archive);

	// 直接搜用户名/组名不可靠（可能就叫 root），改看 ustar 头的 uname/gname
	// 字段是不是全 NUL —— 比按字符串搜索精确。
	const raw = zlib.gunzipSync(fs.readFileSync(archive));
	assert.equal(raw.toString('latin1', 265, 297).replace(/\0+$/, ''), '', 'uname should be empty');
	assert.equal(raw.toString('latin1', 297, 329).replace(/\0+$/, ''), '', 'gname should be empty');
});
