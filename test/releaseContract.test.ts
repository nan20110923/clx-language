/**
 * 发布脚本的**接口契约**：调用方怎么用它，就得怎么测。
 *
 * 这里的三条都来自真实事故，不是设想出来的边界情况：
 *
 *  1. `package-release.mjs` 的 stdout 必须是**恰好一行、内容是产物路径**。
 *     `publish.yml` 写的是 `vsix=$(node scripts/package-release.mjs …)` 然后
 *     `unzip "$vsix"`。脚本早先用 `stdio: 'inherit'` 启动 vsce，vsce 的
 *     "Packaged: …" 和整个 prepublish 输出都进了 stdout，`$vsix` 变成 42 行
 *     字符串，`unzip` 报 "cannot find or open Detected presence of yarn.lock…"。
 *     这个错误只在**打 tag 那次**出现，因为 build.yml 当时不捕获输出 ——
 *     验证路径和真实使用路径不一致，等于没验。
 *
 *  2. `check-vsix-contents.mjs` 的断言必须真的能拒绝东西。它取代了两份已经
 *     漂移的 CI 副本，所以它自己得先说清楚"什么算不合格"。
 *
 *  3. CHANGELOG 顶部的版本号和 package.json 一致。两者手工同步了两次，
 *     靠的是记性。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import * as path from 'node:path';

import { ALLOWED, FORBIDDEN, REQUIRED, checkEntries } from '../scripts/check-vsix-contents.mjs';

const repoRoot = process.env.CLX_REPO_ROOT;
if (!repoRoot) {
	throw new Error('CLX_REPO_ROOT must be set; run tests via `yarn test`.');
}

// ---------------------------------------------------------------------------
// check-vsix-contents：什么算不合格
// ---------------------------------------------------------------------------

/** 一份"全对"的条目列表，用作基线；每条用例只改一处。 */
function healthyEntries(): string[] {
	return [
		...REQUIRED,
		'extension/changelog.md',
		'extension/package.json',
		'extension/res/icon.png',
		'extension/res/clx-std/en/anim.lua',
		'extension/snippets/snippets.json'
	];
}

test('齐全的包没有问题', () => {
	assert.deepEqual(checkEntries(healthyEntries()), []);
});

test('缺一个必需文件会被报出来', () => {
	const entries = healthyEntries().filter(entry => entry !== 'extension/dist/extension.js');
	const findings = checkEntries(entries);
	assert.equal(findings.length, 1);
	assert.equal(findings[0].kind, 'missing');
	assert.match(findings[0].path, /dist\/extension\.js/);
});

test('白名单外的路径会被报出来（源码混进包里的那种）', () => {
	for (const stray of ['extension/src/extension.ts', 'extension/tsconfig.json', 'extension/test/foo.ts']) {
		const findings = checkEntries([...healthyEntries(), stray]);
		assert.equal(findings.length, 1, `${stray} should be rejected`);
		assert.equal(findings[0].kind, 'unexpected');
	}
});

test('打包素材即使落在 res/ 宽前缀下也会被拒', () => {
	// res/ 是宽前缀放行的，所以这一类必须单独挡：它们只有打包脚本读，
	// 进包会让体积从 217 KB 涨到 423 KB。
	for (const asset of ['extension/res/app-icon.ico', 'extension/res/app-icon.icns']) {
		const findings = checkEntries([...healthyEntries(), asset]);
		assert.equal(findings.length, 1, `${asset} should be rejected`);
		assert.equal(findings[0].kind, 'forbidden');
	}
});

test('FORBIDDEN 的每条规则都能命中自己的样本', () => {
	// 防止有人往 FORBIDDEN 里加正则时写成永远匹配不上的形式。
	const samples = ['extension/res/app-icon.ico', 'extension/res/app-icon.icns'];
	for (const sample of samples) {
		assert.ok(
			FORBIDDEN.some(pattern => pattern.test(sample)),
			`no FORBIDDEN pattern matches ${sample}`
		);
	}
	assert.ok(ALLOWED.test('extension/res/icon.png'), 'res/ should be allowed');
});

// ---------------------------------------------------------------------------
// package-release：stdout 是接口
// ---------------------------------------------------------------------------

test('package-release 的 stdout 只有一行，就是产物的绝对路径', { skip: process.platform === 'win32' }, () => {
	// skip on win32: the script shells out to `unzip`/`codesign`-free paths but
	// the test harness itself assumes POSIX `ls`-style behaviour in places, and
	// CI only runs this on Linux/macOS.
	const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clx-pr-'));
	try {
		const stdout = execFileSync(
			process.execPath,
			[path.join(repoRoot, 'scripts', 'package-release.mjs'), '--channel', 'pre-release', '--out', outDir],
			{ cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
		);

		// 恰好一行：末尾的换行不算第二行
		const lines = stdout.replace(/\n$/, '').split('\n');
		assert.equal(lines.length, 1, `expected exactly one line, got ${lines.length}:\n${stdout}`);

		const vsix = lines[0];
		assert.ok(path.isAbsolute(vsix), `expected an absolute path, got ${vsix}`);
		assert.ok(vsix.endsWith('.vsix'), `expected a .vsix path, got ${vsix}`);
		assert.ok(fs.existsSync(vsix), `the printed path does not exist: ${vsix}`);

		// 这正是 publish.yml 下一步会做的事；能过就说明整条链路可用。
		const listing = execFileSync('unzip', ['-Z1', vsix], { encoding: 'utf8' });
		assert.ok(listing.includes('extension/dist/extension.js'));
	} finally {
		fs.rmSync(outDir, { recursive: true, force: true });
	}
});

test('package-release 在通道非法时失败，而不是默默打包', () => {
	const result = spawnSync(
		process.execPath,
		[path.join(repoRoot, 'scripts', 'package-release.mjs'), '--channel', 'nope'],
		{ cwd: repoRoot, encoding: 'utf8' }
	);
	assert.notEqual(result.status, 0);
	assert.match(result.stderr, /--channel must be one of/);
});

// ---------------------------------------------------------------------------
// 版本号一致性
// ---------------------------------------------------------------------------

test('CHANGELOG 顶部的版本号和 package.json 一致', () => {
	// 两者手工同步了两次。改 version 忘了写 CHANGELOG（或反过来）在本地
	// 没有任何症状，要到用户看更新说明时才发现。
	const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
	const changelog = fs.readFileSync(path.join(repoRoot, 'CHANGELOG.md'), 'utf8');

	const top = /^###\s+(\d+\.\d+\.\d+)\s/gm.exec(changelog);
	assert.ok(top, 'CHANGELOG has no `### <version>` heading');
	assert.equal(
		pkg.version,
		top![1],
		`package.json says ${pkg.version} but the newest CHANGELOG entry is ${top![1]}`
	);
});

// ---------------------------------------------------------------------------
// 图标资产：仓库里那份必须就是归档里那份
// ---------------------------------------------------------------------------

/**
 * 这条来自一次真实的工作区漂移：`res/app-icon.*` 被重新生成过（多出一个
 * 1024px 槽位，icns 从 362 KB 涨到 775 KB），但**没有经过任何检查**，
 * 而此前发布的模拟器归档用的是旧的那份。仓库里的"源素材"和线上产物
 * 于是对不上，谁也不知道下次打包会打出什么。
 *
 * 断言内容哈希与归档一致，而不是断言尺寸 —— 尺寸可以因为压缩参数变化而
 * 变，内容才是身份。
 */
test('仓库里的图标素材与已发布归档里的那一份一致', () => {
	// 归档不在仓库里（.artifacts 不入库），所以这条只能在本地有归档时生效。
	// CI 上跳过，但本地跑 `yarn test` 时会检查。
	const archive = path.join(repoRoot, '.artifacts', 'coloplay-darwin-2026-11-30.tar.gz');
	if (!fs.existsSync(archive)) {
		return;
	}

	const entries = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' }).split('\n');
	const iconEntry = entries.find(entry => entry.endsWith('Contents/Resources/AppIcon.icns'));
	assert.ok(iconEntry, 'the archive should carry AppIcon.icns');

	const shipped = execFileSync('tar', ['-xzOf', archive, iconEntry]);
	const source = fs.readFileSync(path.join(repoRoot, 'res', 'app-icon.icns'));

	assert.ok(
		Buffer.compare(shipped, source) === 0,
		`res/app-icon.icns differs from the copy inside ${path.basename(archive)}. ` +
			'If the icon was intentionally regenerated, repack the emulator archive and ' +
			'update the manifest before publishing.'
	);
});
