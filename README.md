# SnapLite

一个参考 Snipaste 的 Windows 屏幕截图 / 贴图工具，使用 **Tauri 2 + Rust + TypeScript** 实现。

## 功能

- **截图（默认 `F1`，被占用时回退 `Ctrl+Alt+F1`）**：冻结所有显示器画面 → 每屏一个遮罩 → 框选区域（遮罩窗口启动后在后台预热并隐藏待命；每次截图先抓屏、前端画好冻结画面后才一次性显示，不会先黑屏；连续截图时秒开，空闲 3 分钟无截图会自动释放预热窗口以节省内存——约 400MB 降到 30MB，下次 F1 冷重建约 0.5 秒，仍不会黑屏；贴图窗口同样画好再显示）。启动链路：三屏并行抓屏 + PNG-fast 编码（约 80–100ms），前端取图解码绘制后一次性异步显示（`ShowWindowAsync`，约 0.1ms），按 `F1` 到遮罩上屏约 **0.16–0.2 秒**，显示瞬间放大镜已在光标处；确认 `Enter`/复制、`F3` 贴图、`Ctrl+S` 保存、`Esc` 退出都是**先立刻收起遮罩**（三屏异步隐藏，约 10–20ms 内全部消失），PNG 编码、写剪贴板、创建贴图窗口都在后台继续，不再等它们做完才收遮罩）
  - 自动检测光标下的窗口 / 控件边界（悬停高亮，单击直接选中窗口）
  - 放大镜 + 像素颜色 / 坐标拾取、尺寸标注、8 向手柄调整、方向键微调（Shift ×10）
  - `Ctrl+A` 全屏选择；双击 / `Enter` / `Ctrl+C` 复制到剪贴板；`Ctrl+S` 另存为 PNG；`Esc` 退出
- **标注**：矩形、椭圆、箭头、画笔、记号笔、马赛克、模糊、文字、序号、橡皮擦；颜色 / 线宽 / 字号 / 颗粒大小可选；撤销 `Ctrl+Z`、重做 `Ctrl+Y`；右键逐步回退
- **贴图（`F3`，被占用时回退 `Ctrl+Alt+F3`）**：把当前选区钉在屏幕最上层；无选区时把剪贴板里的图片贴出来（`Ctrl+C` 后按 `F3`）
  - 拖动移动、滚轮缩放、`Ctrl+滚轮` 调不透明度、双击 / `Ctrl+C` 复制、右键菜单（复制 / 保存为… / 关闭）、`Esc` 关闭
- **设置（托盘菜单「设置…」或 `--settings`）**
  - 热键自定义：点击「截图 / 贴图」的按键框后直接按下新组合键（字母、数字等普通键需搭配 Ctrl / Alt / Shift，`F1`–`F24` 可单独使用），`Esc` 取消；与另一功能重复时即时提示；录制期间两个全局热键暂时停用，结束、取消或直接关闭设置窗口后自动恢复；一键「恢复默认快捷键」（`F1` / `F3`）
  - 「另存为」默认目录：选择任意文件夹或恢复默认（系统「图片」文件夹），`Ctrl+S` 保存时文件对话框从这里打开
  - 修改立即生效并保存到 `%APPDATA%\com.snaplite.app\settings.json`；启动时若设定的热键被其他程序占用，会自动回退 `Ctrl+Alt+F1` / `Ctrl+Alt+F3` 并在设置页用黄色状态提示
- **托盘**：左键单击截图，右键菜单（截图 / 贴图剪贴板图片 / 设置… / 退出）；关闭所有窗口后常驻托盘
- **单实例**：重复启动会转交给已运行的实例（支持 `--capture`、`--pin-clipboard`、`--settings`）

## 目录结构

```
index.html / src/            前端（Vite + 原生 TS，无框架）
  main.ts                    按 URL 参数分发：overlay（截图遮罩）或 pin（贴图窗口）
  ipc.ts                     invoke 封装
  overlay/overlay.ts         遮罩层状态机：框选、放大镜、文字输入、工具栏、导出
  overlay/shapes.ts          标注图形定义、Canvas 绘制、命中测试
  overlay/icons.ts           工具栏 SVG 图标
  pin/pin.ts                 贴图窗口交互
  settings/settings.ts       设置窗口：热键录制、保存目录
src-tauri/src/
  win.rs                     Win32 封装：DPI、显示器枚举、GDI 抓屏（BitBlt）、窗口识别、防截屏
  lib.rs                     命令、遮罩/贴图/设置窗口生命周期、托盘、全局热键、剪贴板、保存对话框
  settings.rs                settings.json 读写（热键、保存目录）
scripts/                     自动化自测脚本（模拟输入、截屏、读剪贴板）
```

## 构建环境说明：没有 VS Build Tools 能编吗？

**能。** VS Build Tools 只是"从源码编译"时用到的工具，不是运行依赖，也不会被打进安装包。

### VS Build Tools 是干什么的

Rust 在 Windows 上默认使用 MSVC 工具链（`stable-x86_64-pc-windows-msvc`），它自身不带链接器，最后把目标文件拼成 `.exe` 时需要：

- `link.exe` —— MSVC 链接器；
- Windows SDK 里的 `kernel32.lib`、`user32.lib` 等系统导入库。

这两样由 Visual Studio Build Tools（勾选"使用 C++ 的桌面开发"）或 Visual Studio 提供，所以 Tauri 官方文档要求安装它。它只参与编译链接，和最终用户无关。

### 三种场景分别要不要

| 场景 | 需要 VS Build Tools 吗 |
|---|---|
| **运行** SnapLite（exe / MSI / NSIS 安装包） | **不需要**。任何 Windows 10/11 (x64) 都行，Win11 自带 WebView2 运行时 |
| **在这台机器上**从源码重新编译（当前配置） | **不需要**，走下面的 GNU 工具链 + 补丁方案 |
| **换一台机器 / 重装 Rust 后 / CI 上**从源码构建 | 二选一：装 VS Build Tools 走标准 MSVC 路线（推荐），或在那边重做一遍 GNU 补丁 |

### 本机的做法：GNU 工具链 + 补丁

本机没有安装 Visual Studio / Windows SDK。rustup 里同时装着 MSVC 和 GNU 两套工具链，默认激活的是 **GNU**（`stable-x86_64-pc-windows-gnu`）。GNU 工具链自带链接器和系统导入库，不依赖 VS 和 Windows SDK，只是缺几样小工具，已经补齐。

**注意：补丁装在本机的 rustup 工具链目录里（属本机环境修改，不在 git 仓库中）。** 目录为：

```
%USERPROFILE%\.rustup\toolchains\stable-x86_64-pc-windows-gnu\lib\rustlib\x86_64-pc-windows-gnu\bin\self-contained\
```

补进去的东西：

| 补齐的东西 | 用途 | 来源 |
|---|---|---|
| `as.exe`、`windres.exe`、`ar.exe`、`ranlib.exe`、`objcopy.exe`、`strip.exe`，以及可用的 `dlltool.exe` | 汇编、编译 Windows 资源（`.rc`）、打静态库、为 raw-dylib 生成导入库（工具链自带的 `dlltool` 因缺 `as` 无法工作） | MSYS2 包 `mingw-w64-x86_64-binutils` |
| `libz-1.dll`、`libzstd.dll`、`libintl-8.dll`、`libiconv-2.dll` | 上面这些 binutils 程序的运行时依赖 | MSYS2 包 `zlib`、`zstd`、`gettext-runtime`、`libiconv` |
| `gcc.exe` | `windres` 编译 `.rc` 时要调用 C 预处理器 `gcc`；这是一个极简 shim，只删掉 `#pragma` 行、其余原样输出 | 源码在仓库 `.toolchain/gcc-shim/`，编译后复制过去并改名 |

仓库里配合的改动：

- **`scripts/tauri.mjs`**：`pnpm tauri` 的包装器。启动 Tauri CLI 前，如果检测到上面打过补丁的工具链目录（存在 `gcc.exe`），就把该目录和 `~/.cargo/bin` 前置进 `PATH`——因为 cargo 的 `[env] PATH prepend` 对 rustc 启动的子进程不生效（实测无效），而且 `~/.cargo/bin` 不在本机 Windows PATH 里。所以 `pnpm tauri dev` / `pnpm tauri build` 直接可用，无需手动配 PATH。
- **`src-tauri/Cargo.toml`**：`crate-type = ["rlib"]`。脚手架默认还包含 `cdylib` / `staticlib`（给移动端用），GNU ld 链接该 DLL 时会报 `export ordinal too large`；桌面应用只留 `rlib` 即可。
- **`.toolchain/gcc-shim/`**：上面 `gcc.exe` 的源码（几十行 Rust，标准库即可编译）。

> 重装/卸载这个 GNU 工具链会把补丁清掉，届时按下面的"方案 B"重做，或改用"方案 A"。

### 在新机器上从源码构建（任选其一）

**方案 A：标准 MSVC 路线（推荐，Tauri 官方支持）**

1. 安装 VS Build Tools 并勾选"使用 C++ 的桌面开发"（含 MSVC 与 Windows SDK）：
   `winget install Microsoft.VisualStudio.2022.BuildTools`，或直接装 Visual Studio Community；
2. `rustup default stable-x86_64-pc-windows-msvc`（首次会提示安装该工具链）；
3. `pnpm install && pnpm tauri build`。

这条路不需要 `gcc.exe` shim 和 MSYS2 binutils；`scripts/tauri.mjs` 检测不到补丁目录会自动只加 `~/.cargo/bin`，仓库代码不用改。GNU 版 `Cargo.toml` 里的 `crate-type = ["rlib"]` 保留即可。

**方案 B：复刻 GNU 补丁（不装 VS）**

1. 从 MSYS2 镜像（如 `https://mirrors.tuna.tsinghua.edu.cn/msys2/mingw/mingw64/`）下载并解包 `.pkg.tar.zst`（Windows 自带 `tar.exe` 可直接解）：`mingw-w64-x86_64-binutils`、`zlib`、`zstd`、`gettext-runtime`、`libiconv`，取出上表列出的 exe / dll；
2. 复制到 rustup 的 `stable-x86_64-pc-windows-gnu\...\bin\self-contained\` 目录（覆盖自带的 `dlltool.exe`）；
3. 编译并放置 shim：`cargo build --release --manifest-path .toolchain/gcc-shim/Cargo.toml`，把 `.toolchain/gcc-shim/target/release/gcc-shim.exe` 复制到同一目录并改名为 `gcc.exe`；
4. 确认默认工具链是 GNU：`rustup default stable-x86_64-pc-windows-gnu`；
5. `pnpm install && pnpm tauri build`。

> CI（如 GitHub Actions 的 `windows-latest` runner）自带 MSVC 和 Windows SDK，按方案 A 直接 `pnpm tauri build` 即可，无需任何补丁。

## 开发 / 运行

```bash
pnpm install
pnpm tauri dev        # 开发模式（Vite HMR + Rust debug）
pnpm tauri build      # 发布构建与安装包（NSIS / MSI），产物在 src-tauri/target/release/
```

命令行参数：`snaplite.exe --capture` 启动后立即截图；`snaplite.exe --pin-clipboard` 把剪贴板图片贴到屏幕；`snaplite.exe --settings` 打开设置窗口（对已运行实例执行同样有效，用于脚本/快捷方式调用）。

自测辅助（调试用环境变量与脚本）：

```bash
# SNAPLITE_SHOW_IN_CAPTURE=1 让遮罩窗口可被系统截屏捕获（自动 UI 测试时观察遮罩用；正常使用不要设置）
# SNAPLITE_OVERLAY_IDLE_SECS=6 调整预热遮罩池的空闲释放秒数（默认 180，测试用）
# SNAPLITE_PERF_FILE=D:\perf.log 把截图启动链路（抓屏/编码/各屏就绪/显示）的时间戳追加写入文件，用于排查延迟
SNAPLITE_SHOW_IN_CAPTURE=1 src-tauri/target/debug/snaplite.exe --capture
powershell -File scripts/shot.ps1 -Out .dev/shot.png [-X -Y -W -H]
powershell -File scripts/input.ps1 -Script "move 300 300; down; move 900 700 12; up; key enter"
powershell -Sta -File scripts/clip.ps1 -Out .dev/clip.png
```

## 已知限制 / 后续可做

- 跨显示器选区暂不支持（选区限定在单个显示器内；多屏时每个屏独立遮罩）
- 抓屏走 GDI BitBlt（对绝大多数桌面内容有效；HDR / 受保护内容会偏暗或抓不到）
- 标注完成后不能再次选中/编辑单个图形（可撤销重做或橡皮擦删除）
- 开机自启（登录 Windows 后自动在托盘运行）暂未做；截图历史、自定义应用图标为后续里程碑
