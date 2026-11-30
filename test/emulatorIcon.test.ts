/**
 * scripts/embed-icon.mjs 的**布局**契约：归档里 `.app` 这一层不能压平。
 *
 * macOS 的 `.app` 层级一旦压平，Dock 上就是一片蓝色文件夹（1.1.0–1.3.1 的
 * 实际状态）—— 目录名不以 `.app` 结尾，LaunchServices 按普通文件夹处理。
 * 清单里的 `executable` 因此必须带 `<名字>.app/` 前缀，这条用**真实清单**来
 * 检查，防止有人手工改回去。
 *
 * PE 层面的图标注入（resedit 会重写段表）不在这里测：`resedit` 是纯 ESM，
 * 而这里的用例会被 esbuild 打成 CJS，静态 import 会失败；它的类型声明又会
 * 把 `lib.dom` 拉进 typecheck，和 tsconfig 的 `WebWorker` 冲突。那部分在
 * `test/embedIconPe.test.mjs` 里用原生 ESM 跑。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { appBundleName, assertSameApp } from '../scripts/embed-icon.mjs';

const repoRoot = process.env.CLX_REPO_ROOT;
if (!repoRoot) {
	throw new Error('CLX_REPO_ROOT must be set; run tests via `yarn test`.');
}

// ---------------------------------------------------------------------------
// 归档布局
// ---------------------------------------------------------------------------

test('appBundleName 接受 .app 里的可执行文件', () => {
	assert.equal(
		appBundleName('coloXtool.app/Contents/MacOS/coloXtool'),
		'coloXtool.app'
	);
});

test('appBundleName 拒绝被压平的布局（Dock 上会变成文件夹图标）', () => {
	assert.throws(
		() => appBundleName('Contents/MacOS/coloXtool'),
		/inside an \.app bundle/
	);
	assert.throws(() => appBundleName('MacOS/coloXtool'), /inside an \.app bundle/);
});

test('assertSameApp 要求库和可执行文件在同一个 bundle 里', () => {
	assert.equal(
		assertSameApp('coloXtool.app/Contents/MacOS/coloXtool', 'coloXtool.app/Contents/Frameworks'),
		'coloXtool.app'
	);
	assert.throws(
		() => assertSameApp('coloXtool.app/Contents/MacOS/coloXtool', 'Contents/Frameworks'),
		/same bundle/
	);
	assert.throws(
		() => assertSameApp('coloXtool.app/Contents/MacOS/coloXtool', 'other.app/Contents/Frameworks'),
		/same bundle/
	);
});

test('清单里的 darwin 条目指向 .app 内部', () => {
	const manifest = JSON.parse(
		fs.readFileSync(path.join(repoRoot, 'res', 'emulator-manifest.json'), 'utf8')
	) as { bundles: { platform: string; executable: string; libraryPath?: string }[] };

	const mac = manifest.bundles.find(b => b.platform === 'darwin');
	assert.ok(mac, 'the manifest should carry a darwin bundle');

	// 这两条就是 Dock 图标的全部前提：目录名得以 .app 结尾，而且库在同一个包里。
	assert.doesNotThrow(() => appBundleName(mac.executable));
	assert.ok(mac.libraryPath, 'the darwin entry must record libraryPath');
	assert.doesNotThrow(() => assertSameApp(mac.executable, mac.libraryPath!));
});

test('图标素材存在且格式对得上平台', () => {
	// pack-emulator 默认从这里取素材；缺了会在打包时才报错，这里提前挡住。
	const ico = path.join(repoRoot, 'res', 'app-icon.ico');
	const icns = path.join(repoRoot, 'res', 'app-icon.icns');

	// ICO: magic 00 01，第三个字段是图像数量
	const icoBytes = fs.readFileSync(ico);
	assert.deepEqual([...icoBytes.subarray(0, 3)], [0, 0, 1], 'ICO directory header');
	assert.ok(icoBytes.readUInt16LE(4) >= 5, 'ICO should carry several sizes');

	// ICNS: 文件头是 'icns' + 大端总长度
	const icnsBytes = fs.readFileSync(icns);
	assert.equal(icnsBytes.toString('latin1', 0, 4), 'icns');
	assert.equal(icnsBytes.readUInt32BE(4), icnsBytes.length, 'ICNS length field');
});

