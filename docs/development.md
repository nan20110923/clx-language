# 开发与部署

本文件面向维护 clx-language 的开发者，说明如何搭环境、构建、调试、打包和发布。扩展的用户说明见根目录的 [README.md](../README.md) 和 [README_zh.md](../README_zh.md)，编码代理的操作约定见 [AGENTS.md](../AGENTS.md)。

- 插件市场：<https://marketplace.visualstudio.com/items?itemName=LifeSmart.clx-language>
- 仓库：<https://github.com/nan20110923/clx-language>

## 环境要求

| 依赖 | 版本 | 说明 |
|---|---|---|
| Node.js | 22 或更高 | 打包和发布用的 `@vscode/vsce` 要求 22 以上，CI 使用 24 |
| yarn | 1.x | 仓库只使用 yarn |
| VS Code | 1.91 或更高 | 与 `package.json` 的 `engines.vscode` 一致 |

扩展本身运行在 Windows 和 macOS 上，模拟器没有 Linux 版本。打包和发布在 Linux 的 CI 上进行，那里只需要构建，不需要运行模拟器。

## 初始化

```bash
git clone https://github.com/nan20110923/clx-language.git
cd clx-language
yarn install
./scripts/setup-hooks.sh   # 启用 pre-commit（跑 typecheck + lint + test + check-public）
```

仓库只使用 yarn。不要运行 `npm install` 或 `npm ci`：npm 会重新生成 `package-lock.json`，并把 `yarn.lock` 改写成 npm 的格式。`npm run <script>` 不受影响。

## 目录结构

```text
src/                            TypeScript 源码，由 esbuild 打包成 dist/extension.js
  extension.ts                  扩展入口，只做装配：注册命令、把各模块的生命周期挂到 subscriptions
  ids.ts                        两个 id（LANGUAGE_ID / DEBUG_TYPE）与设置命名空间的唯一住所
  runClxFile.ts                 选模拟器并启动：自定义路径或按需下载；运行和调试共用这一条
  language/                     语言侧
    languageServer.ts           CLX 语言服务器（LuaLS）启停
    lualsServer.ts              LuaLS 包的 VS Code 适配：清单、缓存根、状态栏进度
    lualsBundle.ts              LuaLS 包的纯逻辑：清单校验（带 arch）、就绪判定
    lualsConfig.ts              生成 LuaLS 的 configpath 内容
    includePath.ts              #include/#blob/#png 路径补全的纯逻辑
    includeCompletion.ts        上面那个的 VS Code adapter
    languageConfiguration.ts    括号、注释、缩进规则
  emulator/                     模拟器侧
    emulator.ts                 模拟器包的 VS Code 适配：清单文件、缓存根、确认弹窗、进度条
    emulatorBundle.ts           模拟器包的纯逻辑：下载、sha256、tar 解压、原子替换（不 import vscode）
    emulatorProcess.ts          模拟器进程生命周期：spawn、调试通道就绪、终止；3563 只在这里定义
  debug/                        调试侧
    debugSession.ts             调试适配器（DAP）：只做协议翻译
    debugChannel.ts             调试通道：framing、请求串行化、异步 @ 停止帧（不 import vscode）
    luaProtocol.ts              应答体解析：bt / i local / i b / src / @ 帧 / shot / vmlist（不 import vscode）
    lineMapping.ts              .clx 行号 ↔ __lua__ 行号校准（不 import vscode）
    luaValue.ts                 DAP 裸文本值 → Lua 字面量（不 import vscode）
    testAutomation.ts           注入/截图命令的应答解析（不 import vscode）
    testAutomationCommands.ts   命令面板 adapter
    configurationProvider.ts    解析 launch 配置
    activate.ts                 注册调试适配器工厂和 inline values
test/                           node:test 用例，覆盖上面三个不 import vscode 的 module
syntaxes/.tmLanguage.json       TextMate 语法
snippets/snippets.json          代码片段
language-configuration.json     语言配置
res/clx-std/{en,zh}             CLX 内置 API 存根
res/clx-lua/{en,zh}             CLX 的 Lua 方言差异
res/luals/clx.lua               LuaLS 插件：屏蔽 .clx 的非 Lua 段
res/luals-manifest.json         LuaLS 包清单
res/emulator-manifest.json      模拟器包清单，指向 GitHub Releases
scripts/pack-emulator.mjs       模拟器打包脚本
scripts/pack-luals.mjs          LuaLS 裁剪打包脚本
scripts/pack-common.mjs         打包脚本共用工具
docs/                           开发、部署文档和决策记录
dist/                           esbuild 打包产物，不入库；会被装进插件包
.artifacts/                     模拟器 tar.gz 和 vsix，不入库也不进插件包
```

## 构建

```bash
yarn build    # 打包到 dist/extension.js，带 sourcemap
yarn watch    # 监听文件改动，自动重新打包
```

`package.json` 的 `main` 指向 `dist/extension.js`，所以 `dist/` 缺失时扩展无法激活，所有命令都会提示找不到。执行过一次 `yarn build` 即可。

### 运行时要点

- **语言服务器**：LuaLS，按需下载到 `globalStorageUri/luals/`，不需要 Java。清单 `res/luals-manifest.json` 指向 GitHub Releases，**已发布的 asset 永久不删**。`.clx` 的格式差异由 `res/luals/clx.lua` 插件处理（把非 Lua 段替换成等宽注释），LuaLS 源码未改动。

  **打包、补丁原理、升级流程、排查手册都在 [`docs/luals.md`](luals.md)。** 那一份是权威，不要在这里重复维护。要点速记：`meta/template/` 必须保留（标准库定义的源码模板），`meta/` 下的其他目录是 Unity/.NET 绑定和第三方框架，删；三个平台都要打；清单里的 `arch` 必填。

- **模拟器的启动方式**：用 `child_process.spawn` 传参数数组，`coloXtool -d <目录>/ -r <文件>`，调试时加 `-x`。不要改回拼接 shell 字符串的写法：Windows 的 cmd.exe 不认单引号，路径里的引号会被当成路径的一部分，表现是 `EIE:open file err`。
- **模拟器不再随包分发**：1.1.0 起按需下载到 `context.globalStorageUri/emulators/ColoPlay-<platform>-<date>-<sha前8位>/`，由 `src/emulator/emulator.ts`（VS Code 适配）和 `src/emulator/emulatorBundle.ts`（纯逻辑）共同管理。首次下载前弹一次确认，之后静默复用缓存。缓存目录里写 `.complete` 标记，缺失或可执行文件不在就整个重下。

  归档来源是官方发布页 <https://x.cololight.com/mweb/docs/examples>。发布新模拟器包的流程：

  ```bash
  # 1. 从官方页下载 zip，解压到临时目录。
  #    macOS 要解到一个**上层目录**，让 coloXtool.app 保持完整（见下面"图标"）。
  #    --date 决定归档名，也写进缓存目录名。上游出了新构建就用上游日期；
  #    只是重新打包同一份构建（换图标、改打包方式）就用打包当天的日期，
  #    并新建一个 release tag —— 已发布 asset 的 sha256 不能变，同名不能覆盖。

  # 2. 打包（自动补图标、算 sha256 和体积）
  node scripts/pack-emulator.mjs --product ColoPlay --platform darwin \
    --dir /tmp/mac --exe coloXtool.app/Contents/MacOS/coloXtool \
    --library coloXtool.app/Contents/Frameworks --date 2026-11-30

  node scripts/pack-emulator.mjs --product ColoPlay --platform win32 \
    --dir /tmp/win/coloXtool_win32 --exe coloXtool.exe --date 2026-11-30

  # 3. 上传到 Release（tag 用清单里的 release 字段）
  gh release create emu-2026-11-30 .artifacts/*.tar.gz

  # 4. 把 .artifacts/*.json 的内容合并进 res/emulator-manifest.json，
  #    同时改 release 字段，然后提升 package.json 版本并发布扩展
  ```

  **运维要点：**

  - **已发布的 asset 永久不删。** 清单编译在插件里，旧版扩展会一直指向它发布时的那个 tag。
  - **同名 asset 不能重新上传不同内容。** 清单里的 sha256 是死的，覆盖 asset 会让**已经装好的旧版扩展**下载后校验失败。重新打包时新建一个 release tag、用新的 `--date`（打包当天的日期），旧 tag 和旧 asset 原样留着。`--suffix` 可用于同一 tag 内再区分，但正常流程不需要它。
  - **macOS 的 `--dir` 是 `.app` 的父目录，不是 `.app` 本身。** 传错的话归档里只有 `Contents/...`，LaunchServices 会把解出来的目录当成普通文件夹 —— Dock 上就是一片蓝色文件夹（1.1.0–1.3.1 就是这个状态）。`pack-emulator.mjs` 现在会直接拒绝这种布局，`test/emulatorIcon.test.ts` 也会盯着清单里的 `executable`。
  - **图标是打包时补的，不重新编译 coloXtool。** 两个平台的官方包都没有图标（详见下面"模拟器图标"），`scripts/embed-icon.mjs` 负责补上。跳过用 `--icon none`。

  **不要用仓库历史里的 `debugger/` 二进制**。那批是 2023/2024 的，官方此后改了三件事：不再单独发布 Nature、macOS 改成 `.app` bundle、字体编译进可执行文件。用旧包会得到与官方不一致的行为。

- **模拟器图标**：官方两平台的包都不带图标，我们打包时补（`scripts/embed-icon.mjs`，素材是 `res/app-icon.ico` 和 `res/app-icon.icns`）。**不需要重新编译 coloXtool，也不需要上游配合。**

  - **macOS**：官方 `Info.plist` 里没有 `CFBundleIconFile`，`Resources/` 下也没有 `.icns`，所以它本身只显示系统空白图标。补法是放 `.icns` + 写键 + **重签**。`Info.plist` 被签名封印（CodeDirectory 单独存它的哈希），改完不重签会得到 `invalid Info.plist (plist or signature have been modified)`：进程能起，但什么都不做，连 `.rom` 都不生成。重签用 ad-hoc（`codesign --force --sign -`），和官方一致。归档过一遍 tar.gz 之后签名依然有效（解压端会还原文件模式，且不解 xattr）。
  - **Windows**：`coloXtool.exe` 的 `.rsrc` 里只有 `RT_MANIFEST`，一个图标都没有。窗口图标是 SDL2 2.28.3 的 `SDL_RegisterApp` 运行时取的（`ExtractIconEx(exePath, 0, ...)` —— "exe 里的第一个图标组"），所以补一个 `RT_GROUP_ICON` #1 就够了。exe 没有证书目录、PE checksum 是 0，改完不用重签也不用重算校验和。
  - **工具选型**：用 `resedit`（纯 JS，MIT，devDependency）而不是 `rcedit`。后者是 Windows 原生 exe，在 macOS/Linux 上要装 Wine，而打包模拟器只在这两个平台上手工做。
  - **改完必须验证**：`injectWindowsIcon` 会重新解析产物，断言除 `.rsrc` 外每个段的字节与入口点都没变，然后才允许落盘。这不是形式主义 —— resedit 在 `.rsrc` 变大时会把 `.reloc` 整体后移并重写 DataDirectory 和 `SizeOfImage`，这些行为在 mac 上验证过，但不是库的承诺。
  - **Windows 的图标只能靠真机确认**。结构校验在 mac 上能做，但"双击起得来"只能在 Windows 上看。控制台窗口（subsystem 3）的图标归 conhost/Windows Terminal，不受 exe 资源影响；被改的是 SDL 自己那个游戏窗口和任务栏项。

- **模拟器的选择**：只有两条路。`clx-language.debugger` 为 `Custom` 且填了 `debuggerCustomPath` 时完全接管，不下载也不回落；否则用下载的官方包。`Nature` 选项已废弃，等价于 `Default`。
- **设备规格不枚举**：首行只要匹配 `coloX-<字母数字>` 或 `X-<宽>x<高>` 就交给模拟器判断。不要重新引入 `(4|16|32)` 白名单，官方会加新规格。
- **调试适配器是内联的**：`src/debug/activate.ts` 注册的工厂返回 `DebugAdapterInlineImplementation`，调试会话运行在扩展进程里。`package.json` 里 `debuggers[0]` 不需要 `program` 字段。
- **调试通道**：本机 TCP 3563，只允许一个客户端连接。`-x` 启动的模拟器会停在 `XLUADBG wait`，必须收到 `c` 才执行，所以 `configurationDoneRequest` 里要真的发 `c`；同理声明了 `supportsTerminateRequest` 就必须覆写 `terminateRequest`。协议层全部在 `src/debug/debugChannel.ts` 与 `src/debug/luaProtocol.ts`。
- **断点打在原始 `.clx` 文件上**，不生成 `debug_temp.clx` 副本：模拟器只认内部名为 `__lua__` 的缓冲区。行号换算见 `src/debug/lineMapping.ts`，映射建立不起来时拒绝启动调试。详见 `docs/adr/0002-breakpoints-on-the-original-file.md`。
- **`i local` 拿不到局部变量**（模拟器侧的帧偏移 bug）。内嵌的 Lua helper 硬编码了 `debug.getlocal(frame + 2, …)` 的 `+2`，帧偏移错，报的是卡带顶层 chunk。同一帧上 `p <名字>` 是正确的，所以 Variables 面板的 Locals 会明确提示改用 `p`。不要试图靠解析 `i local` 的文本凑出局部变量。
- **`src __lua__` 应答里的 `__lua__:N`，N 是行数不是起始行号**，且**比正文行数少 1**（文件末尾空行不计）。别拿它做行号校验，正文是权威。历史上它被误读成"`__lua__` 段在原文件里的起始行"，导致断点整体错位。
- **协议权威来源**：模拟器官方源码的 `c/coloX/src/coloX_dbg.cpp` 是权威实现（文档是摘要，漏掉应答体形状和错误文本）；`c/coloX/guide/debug.md` 是官方文档；`dbgtool/` 是手工客户端参考。改协议层前先对照它们，`help` 命令也能从模拟器直接问出全量命令表。
- **运行成功与否的判断**：看文件同级目录是否出现 `.rom`，不要看 3563 端口有没有打开。加载失败时模拟器也会继续运行并监听端口。ROM 由模拟器自己写成 sidecar（`<文件名>.clx.rom`），扩展不参与生成 —— 能不能生成取决于模拟器包的编译期宏，见下一条。

  **对照基线** —— 卡带真的被解析时，日志里一定依次出现这三段：

  ```
  load cart <dir>/ <file>
  !!!ROM GEN <dir>/<file>.rom!!!          ← 缺这行 = 根本没进解析流程
     sprites:00000  map:24900  flags:2C900 …    ← 内存布局，紧随其后
  ======waiting for client's request on TCPPORT:3563 ======
  ```
- **ROM 生成靠模拟器的编译期宏 `COLOX_AUTO_GEN_ROM`**。这是两个平台历史上行为不同的唯一原因，也是排查"没有 `.rom`"的起点。

  - `coloX_cart.c` 里加载卡带后，只有开了该宏才调 `coloX_cart_export()` 写 `.rom`。
  - **2026-11-19 的 Windows 包没开**（`SConstruct` 只在 `NatureType == 'mac'` 分支加这个宏），所以加载卡带后从不生成。**2026-11-27 起的 Windows 包已开**，与 macOS 一致。
  - 判据：该宏同时控制 `lua_setglobal(L, "__vm_auto_gen_rom")`，所以可用**裸字符串**判断。`strings -a coloXtool.exe | grep -cx "__vm_auto_gen_rom"`：1 = 宏已开，0 = 未开。**不要用 `grep -c`** —— 内嵌 BIOS 脚本里有 `if __vm_auto_gen_rom then` 的源码文本，会把计数抬到 2。
  - 同一个宏还控制**内存布局日志**（`sprites:00000 map:24900 …`）和**报错时打印源码行**。老 Windows 包输出里缺这两样是同一个原因，不是故障；新包起都有了。

  **排查"没有 `.rom`"**：先看日志里有没有 `!!!ROM GEN`。

  - 没有这行 → 卡带没被解析。检查首行设备规格，以及编码（UTF-8 BOM 会让模拟器静默回落到 BIOS 菜单）。
  - 有 `!!!ROM GEN FAIL…` → 解析成功、写盘失败。多半是 `-d` 丢了尾分隔符：模拟器内部用 `'%s/%s%s'` 拼路径，少了就拼成 `projgame.clx.rom`，**既不报错也不生成**。实测：`-d /p/proj` 静默无输出、无 ROM；`-d /p/proj/` 正常生成。

  已实测排除的因素（不要重复怀疑）：中文路径、UTF-8/GBK 内容、CRLF、纯 CR、Ctrl-Z。

  模拟器的输出都会进 **CLX Emulator** 输出通道（`logEmulatorOutput`）。以前 `startEmulator` 的 `onStdout` 从来没人传，这些行只进 DevTools console —— 排查时等于把唯一的线索丢掉。
- **Windows 包的 CRT 必须是 Release 版**。2026-11-19 那批链接的是 MSVC **Debug** CRT（`MSVCP140D.dll`、`VCRUNTIME140D.dll`、`VCRUNTIME140_1D.dll`、`ucrtbased.dll`），官方 zip 一个都不带，而这些 DLL **不在微软 REDIST 列表里、不允许随应用分发**（装 `vc_redist.x64.exe` 也没用，那只装 Release CRT）。症状是进程在加载镜像阶段就死，`spawn` 的 `error` 只有 `ENOENT`/`UNKNOWN`。

  2026-11-27 的包已改为 Release CRT（`MSVCP140.dll` / `VCRUNTIME140.dll` / `VCRUNTIME140_1.dll`），并把这几个 DLL 连同 `libcurl.dll`、`zlib.dll`、`zlib1.dll` 一起打进归档，**依赖完全自足**。注意 `zlib.dll` 与 `zlib1.dll` 内容相同但**都必需**：`coloXtool.exe` 导入前者，`libcurl.dll` 导入后者。

  核对方法（在 macOS 上就能做，不需要 Windows）：

  ```bash
  objdump -p /tmp/win/coloXtool.exe | grep 'DLL Name'
  ```

  出现带 `D` 的 Debug 版就是问题包；只有 `MSVCP140.dll` / `VCRUNTIME140.dll` 是正常的。

  只在 spawn **真的失败**时才检查 Debug CRT（`missingWindowsDebugCrt`，纯逻辑在 `emulatorBundle.ts`）。不做启动前拦截：能在 Windows 上正常跑模拟器的机器不该被挡住。
- **macOS Gatekeeper**：官方 macOS 包是 ad-hoc 签名、未公证。插件通过 `https` 下载的文件不带 quarantine 属性，能直接跑；手工下载再指定路径的情形会被拦，需要 `xattr -d com.apple.quarantine`。

## 本地调试扩展

在 VS Code 里按 `F5`，启动配置是 `Extension`，会打开 Extension Development Host。

`outFiles` 指向 `dist/`（esbuild 的实际产物）。如果 `src/` 里的断点绑不上，先确认 `yarn build` 跑过、`dist/extension.js` 存在。

在 Development Host 里手工验证的内容：

1. 打开一个 `.clx` 文件：语法高亮立即可用；状态栏下载完成后补全与 hover 正常。
2. `#include ` 后触发补全能列出同目录文件；`__gfx__` 段不出现语法错误。
2. 输入 `template` 能出现模板片段，新建文件后首行带设备规格标识。
3. 点击编辑器右上角的运行按钮或按 `F5`，模拟器启动，并在文件的同级目录生成 `.rom`。
4. 左侧切到 Run and Debug 启动调试。断点应显示为已填充的圆点并落在原始 `.clx` 文件上。判断文件是否加载成功看 `<文件名>.clx.rom` 是否生成，不要看 3563 端口 —— 加载失败时它也会监听。调试期间不要另外连接 3563 端口，第二个连接会挤掉扩展自己的连接，看起来像调试功能坏了。

## 检查

```bash
yarn typecheck   # tsc --noEmit
yarn lint        # eslint src
yarn test        # node:test，覆盖协议解析、行号映射、DAP 请求处理
yarn check-public  # 确认没有本机路径/内网地址/凭据；:history 连 git 历史一起查
yarn e2e         # 需要图形界面和模拟器，见下
```

交付前这几条都要过，而且 `yarn package` 必须能出 vsix。

### 敏感信息检查

**这个仓库是 public。** 代码、文档、提交历史、GitHub Releases 上的 asset 全部对外
可见，而且**历史删不掉** —— 把文件从工作区删掉之后，`git log` 里依然能翻出来。

`scripts/check-public.mjs` 拦四类：

| 类别 | 例子 |
|---|---|
| 本机绝对路径 | `/Users/<name>/...`、`C:\Users\<name>` |
| 内网地址 | `10.x`、`192.168.x`、`*.local`、`*.internal`、`*.vicp.net`、`http://host:port/svn/` |
| 凭据 | `ghp_*`、`github_pat_*`、私钥块、`password = "..."` 这类硬编码 |
| 本地垃圾 | `.DS_Store`、`__MACOSX`（打包脚本另有独立检查） |

三个触发点：

- **pre-commit**：只查暂存区（`--staged`），快
- **CI**：`yarn check-public --history`，连整个 git 历史一起查
- **手动**：`yarn check-public` 查全部被追踪的文件

误报的处理方式分两种：

- **当前文件**：在那一行加 `allow-public` 注释，检查会跳过整行
- **历史里的旧内容**（文件已改或已删，标记加不进去）：在
  `scripts/check-public.mjs` 的 `HISTORY_ALLOWLIST` 里登记路径，**并写明理由**。
  只登记路径不登记内容 —— 那些文件在当前工作区仍要过完整检查。

不要因为"懒得看"就往白名单里加东西。这个脚本的全部价值在于它真的会失败。

类型检查只走 `tsc --noEmit`，不要把 tsc 的产物写到磁盘；构建统一用 esbuild。

### 端到端冒烟测试

`yarn e2e` 在隔离的 VS Code Extension Development Host 里跑一次真实调试：断点、调用栈、Watch、Globals、`!input?`、截图，并断言不生成 `debug_temp.clx`、不往工作区写 BMP。

**不进 CI**：需要图形界面和模拟器二进制（模拟器没有 Linux 版）。本地改完调试相关代码应该跑一次。

它固化了几条只有手工验证时才会踩的坑：

- `settings.json` 必须在 `<user-data-dir>/User/` 下。放到 `<user-data-dir>/` 根不报错、也没人读，表现是"配置没生效"。
- 模拟器必须已缓存，或用 `CLX_E2E_EMULATOR` 指本地副本。headless 下首次下载的确认框是模态的，会卡死。
- `.rom` 的实际文件名是 `<文件名>.clx.rom`。
- 卡带必须有 `__lua__` 区段，否则模拟器静默回落到 BIOS 菜单，`src __lua__` 返回的是菜单源码。

环境变量：`CLX_E2E_CODE` 指定 VS Code、`CLX_E2E_EMULATOR` 指定模拟器、`CLX_E2E_KEEP=1` 保留临时目录看日志。

### 测试

测试在 `test/`，用 Node 内置的 `node:test`，零额外依赖。`yarn test` 会调 `scripts/run-tests.mjs`：先用 esbuild 把每个 `.test.ts` 打成 CJS 放到临时目录，再交给 `node --test`。

之所以要预打包而不是直接跑 TS：Node 22 的 `--experimental-strip-types` 不支持构造函数参数属性（`constructor(private readonly x)`）这类语法。用 esbuild 是现有依赖，比引入 ts-node 或给测试单配一套 tsconfig 都简单。

**能测的前提是 module 不 import `vscode`。** `debugChannel.ts`、`luaProtocol.ts`、`lineMapping.ts`、`luaValue.ts`、`testAutomation.ts`、`emulatorBundle.ts` 都遵守这条，所以在普通 Node 里就能跑。要在这些文件里用编辑器能力时，从参数注入结构类型（参考 `emulatorBundle.ts` 的 `ProgressSink` / `Cancellation`），不要 import `vscode`。

### 为什么 TypeScript 停在 5.9.3

`typescript` 目前锁在 **5.9.3**，而 npm 上的 `latest` 已经是 7.x。这是有意停住的，不要当成遗漏。

TypeScript 7 是原生重写版，通过平台二进制分发。它在 `package.json` 里只声明 `"./lib/version.cjs"` 作为主入口，**`require("typescript")` 因此只返回 `{ version, versionMajorMinor }`** —— 编译 API 全在 `./unstable/*` 下，没有稳定的 `createSourceFile` / `Program`。

`@typescript-eslint` 启动时要 `require("typescript")` 拿完整 API，所以直接升 TS 7 会让 `yarn lint` 抛 `typescript-eslint does not support TS 7.0`。官方推荐的共存办法是把 `typescript` 指向 TS 6 的兼容包、TS 7 用别名提供 `tsc`：

```json
"@typescript/native": "npm:typescript@^7.0.2",
"typescript": "npm:@typescript/typescript6@^6.0.2"
```

**这套方案在 npm 下验证可用**（`tsc` 跑 7.0.2，eslint 用 TS 6 API，两者都正常、无 peer 冲突），但 **yarn 1 不支持 npm alias 语法** —— 在空白项目上也会报 `Received malformed response from registry for undefined`。

所以现状是：升 TS 7 必须同时换包管理器（yarn 4 或 npm）。而 TS 7 的收益主要是 `tsc` 提速，这里 `yarn typecheck` 本来只要 1.4 秒，感知不到；丢掉 lint 的代价却是实打实的。等哪天某个依赖真的要求 TS 7，再连同包管理器一起换更划算。

要在 5.9.3 上继续：`@typescript-eslint@8` 的 peer 范围是 `typescript >=4.8.4 <6.1.0`，5.9.3 在里面，lint 可以正常用。

## 打包

```bash
yarn package
```

在 `.artifacts/` 生成 `clx-language-<version>.vsix`，已被 git 忽略。打包时会自动执行 `vscode:prepublish`，把 `src/extension.ts` 压缩打包进 `dist/extension.js`。

`dist/` 和 `.artifacts/` 的分工：`dist/` 放**会被装进插件包**的构建产物（`extension.js`），`.artifacts/` 放**交出去**的东西（模拟器 tar.gz、vsix）。不要把 vsix 放进 `dist/`：`vscode:prepublish` 每次先 `rimraf dist`，上一份产物会被一起删掉。

依赖分两层：运行时用到的 `@vscode/debugadapter`、`@vscode/debugprotocol`、`vscode-languageclient` 在 `dependencies`，其余在 `devDependencies`。esbuild 把它们全部内联进 `dist/extension.js`，所以打包要带 `--no-dependencies`，不然 vsce 会额外塞一份 `node_modules`（56 文件 → 409 文件）。`yarn package` 已带这个标记。

插件包的内容由 `.vscodeignore` 控制。下面这些必须留在排除列表里：

- `AGENTS.md` 和 `docs/**`：只需要给开发者看，不需要分发给用户。
- `.github/**`：vsce 内置的 `.github` 排除项匹配不到目录下的文件，必须显式写。
- `src/**` 和 `tsconfig.json`：`src/` 已经被 esbuild 打成一个 `dist/extension.js`，运行时没有读者。

检查包内容：

```bash
unzip -l .artifacts/clx-language-*.vsix
```

出厂内容应该只有 `dist/`、`res/`、`syntaxes/`、`snippets/`、`language-configuration.json` 和几个 md。出现 `.ts`、`out/` 或 `tsconfig.json` 就说明 `.vscodeignore` 漏了。CI 的 `Build VSIX` workflow 会断言同样的内容。

模拟器归档里的可执行位由 `src/emulator/emulatorBundle.ts` 按 tar 头的 mode 还原，所以打包脚本必须在 macOS/Linux 上运行（保持源文件权限），不要用会丢权限的工具重新压缩。`scripts/pack-emulator.mjs` 会拒绝 symlink 和非普通文件。

`src/emulator/emulatorBundle.ts`、`src/debug/debugChannel.ts`、`src/debug/luaProtocol.ts`、`src/debug/lineMapping.ts` 都不 import `vscode`，所以可以直接在普通 Node 里测试，不必启动 VS Code。跑 `yarn test` 即可（node:test，由 `scripts/run-tests.mjs` 用 esbuild 预打包后执行）：

```bash
# 单独打包成 CJS 后即可 require，验证 tar 解析和路径穿越防护
esbuild src/emulatorBundle.ts --bundle --format=cjs --platform=node --outfile=/tmp/eb.js
node -e "const {extract}=require('/tmp/eb.js'); /* ... */"
```

它导出的 `parseManifest`、`findBundle`、`locateBundle`、`provision`、`extract` 都是纯函数式的入口；进度和取消通过 `ProgressSink`、`Cancellation` 结构类型注入，测试传假对象即可。新增处理归档字节的逻辑必须留在这个文件里。

## 发布

发布由 GitHub Actions 完成，配置在 [`.github/workflows/publish.yml`](../.github/workflows/publish.yml)，通过 Marketplace Trusted Publishing（OIDC）认证，不需要在仓库里保存任何令牌。

### 两种通道

**优先用 tag**，因为 tag 不可变、能指名到具体提交；手动 trigger 事后无法从版本号
追溯到是哪个提交构建的。

| tag | 通道 |
|---|---|
| `v1.3.0` | 正式版 |
| `v1.3.0-rc.1` | 预发布 |

tag 名是唯一携带通道信息的地方，因为 **`package.json` 的 `version` 不能带
`-beta` / `-rc` 这类后缀** —— vsce 会直接拒绝。预发布是写在 vsix 里的一个
`preRelease` 属性，版本号本身仍是 `1.3.0`。

所以 `v1.3.0-rc.1` 和 `v1.3.0` 的版本号**相同**，tag 名靠后缀区分通道。

**但你不能把两个都发出去。** 一个版本号只能发布一次，跨通道也一样：vsce 的判重
只比 `version` 和 `targetPlatform`，不看 `preRelease`。`v1.3.0-rc.1` 发成功之后，
`v1.3.0` 会得到 `already exists.`。想从预发布转正式版，必须换一个新版本号
（发 `1.3.1` 或 `1.3.0.1` 那样的新号），并把 CHANGELOG 写在新号下。

同样地，**同一版本的第二个 `-rc` 也发不出去**。1.3.1 只发过 `rc.1`，而 1.3.2 的
修正只能占用 `1.3.2` 这个新号 —— 这就是 1.3.1 在版本序列里被跳过的原因。

同一次发布只需要一条 CHANGELOG 条目，测试期不用为 `-rc` 单独写。

### 发布步骤

1. 在 `CHANGELOG.md` 顶部按现有格式添加一条：`### <版本> (YYYY-MM-DD)`。
2. 把 `package.json` 的 `version` 改成同一个版本号。
3. 提交并推送到 `main`。
4. 打 tag 并推送：

   ```bash
   # 预发布
   git tag v1.3.0-rc.1
   git push origin v1.3.0-rc.1

   # 测过之后发正式版（同一个提交，换个 tag）
   git tag v1.3.0
   git push origin v1.3.0
   ```

5. 在仓库的 Actions 页确认运行结果。

workflow 会校验 tag 形如 `v<version>` 或 `v<version>-rc.<n>`，`<version>` 必须与
`package.json` 完全一致，否则在发布前退出。

应急时也可以在 Actions 页手动运行，用 `channel` 输入选 `stable` / `pre-release`。
这条路不留 tag 锚点，只在确实需要时用。

### 发布前会跑什么

`publish.yml` 和 `build.yml` 跑同一套门，所以推 tag 不会绕过检查：

- `typecheck`、`lint`、`test`
- `check-public --history`（这个仓库是 public，发布前再确认一遍）
- 打包并断言包内容（必需文件都在、没有源码混进去）

历史上这里什么都不检查 —— `build.yml` 只在非 `main` 分支跑，所以从 `main` 直接
打的 tag 会未经任何验证进市场。现在补上了。

### 其他限制

- 不要手动执行 `vsce publish`，也不要把任何令牌写进仓库或日志。
- 版本号只支持 `主版本.次版本.修订号`。**已经发布过的版本号不能重复使用，跨通道也不行。**

  vsce 的判重条件是 `v.version === manifest.version && v.targetPlatform === options.target`，
  **不看 `preRelease`**（`@vscode/vsce/out/publish.js` 的 `versionExists`），所以：

  | 已发布 | 想再发 | 结果 |
  |---|---|---|
  | `1.3.1` 预发布 | `1.3.1` 正式 | ❌ `already exists.` |
  | `1.3.1` 预发布 | `1.3.1` 再发预发布 | ❌ `already exists.` |
  | `1.3.1` 预发布 | `1.3.2` 预发布 | ✅ |

  这与官方文档一致（"Versions must be different between pre-release and regular
  releases"，并建议预发布用递增的新号）。workflow 没有 `--skip-duplicate`，
  所以重复会直接让 job 失败。
- 推送到 `main` 不会触发发布。

### Trusted Publishing 配置

如果需要在新的 publisher 上重新配置：

1. 用对 publisher 有权限的 Microsoft 账号登录 <https://marketplace.visualstudio.com/manage/publishers>。
2. 打开 **LifeSmart** publisher，选择 **Trusted Publishing**，展开 **Create**。
3. 按下面填写后点 **Create**：

   | 字段 | 值 |
   |---|---|
   | Policy name | 任意描述性名称，例如 `clx-language release` |
   | Repository owner | `nan20110923` |
   | Repository | `clx-language` |
   | Workflow | `publish.yml` |
   | Environment | 留空 |

4. 大小写要和 GitHub 完全一致，Repository 不带 owner 前缀。如果仓库是私有的，创建策略后要在 48 小时内跑一次 workflow 完成激活。

## 文档说明

| 文件 | 读者 | 说明 |
|---|---|---|
| `README.md`、`README_zh.md` | 扩展用户 | 用户指南。`README.md` 就是插件市场的 DETAILS 页面 |
| `docs/development.md` | 开发者 | 本文件 |
| `docs/luals.md` | 维护语言服务器的人 | **LuaLS 的打包、补丁和升级手册。** 改 `res/luals/clx.lua`、升级 LuaLS、排查语言功能问题前先读它 |
| `docs/test-automation.md` | 写卡带做回归测试的人 | 注入输入与截图的命令参考。README 里只留了一行指引 |
| `docs/adr/` | 开发者 | 决策记录。0001 模拟器包外置、0002 断点打在原文件、0003 换掉 Java 服务器 |
| `AGENTS.md` | 编码代理、开发者 | 命令、约定和验证清单 |
| `CHANGELOG.md` | 扩展用户 | 发布记录，同时显示在插件的 Changelog 页 |
