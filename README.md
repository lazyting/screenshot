# SnapLite

一个参考 Snipaste 的 Windows 屏幕截图 / 贴图工具，使用 **Tauri 2 + Rust + TypeScript** 实现。

## 功能

- **截图（默认 `F1`，被占用时回退 `Ctrl+Alt+F1`）**：冻结所有显示器画面 → 每屏一个遮罩 → 框选区域
  - 自动检测光标下的窗口 / 控件边界（悬停高亮，单击直接选中窗口）
  - 放大镜 + 像素颜色 / 坐标拾取、尺寸标注、8 向手柄调整、方向键微调（Shift ×10）
  - `Ctrl+A` 全屏选择；双击 / `Enter` / `Ctrl+C` 复制到剪贴板；`Ctrl+S` 另存为 PNG；`Esc` 退出
- **标注**：矩形、椭圆、箭头、画笔、记号笔、马赛克、模糊、文字、序号、橡皮擦；颜色 / 线宽 / 字号 / 颗粒大小可选；撤销 `Ctrl+Z`、重做 `Ctrl+Y`；右键逐步回退
- **贴图（`F3`，被占用时回退 `Ctrl+Alt+F3`）**：把当前选区钉在屏幕最上层；无选区时把剪贴板里的图片贴出来（`Ctrl+C` 后按 `F3`）
  - 拖动移动、滚轮缩放、`Ctrl+滚轮` 调不透明度、双击 / `Ctrl+C` 复制、右键菜单（复制 / 保存为… / 关闭）、`Esc` 关闭
- **托盘**：左键单击截图，右键菜单（截图 / 贴图剪贴板图片 / 退出）；关闭所有窗口后常驻托盘
- **单实例**：重复启动会转交给已运行的实例（支持 `--capture`、`--pin-clipboard`）

## 目录结构

```
index.html / src/            前端（Vite + 原生 TS，无框架）
  main.ts                    按 URL 参数分发：overlay（截图遮罩）或 pin（贴图窗口）
  ipc.ts                     invoke 封装
  overlay/overlay.ts         遮罩层状态机：框选、放大镜、文字输入、工具栏、导出
  overlay/shapes.ts          标注图形定义、Canvas 绘制、命中测试
  overlay/icons.ts           工具栏 SVG 图标
  pin/pin.ts                 贴图窗口交互
src-tauri/src/
  win.rs                     Win32 封装：DPI、显示器枚举、GDI 抓屏（BitBlt）、窗口识别、防截屏
  lib.rs                     命令、遮罩/贴图窗口生命周期、托盘、全局热键、剪贴板、保存对话框
scripts/                     自动化自测脚本（模拟输入、截屏、读剪贴板）
```

## 构建环境说明（本机）

本机没有安装 Visual Studio / Windows SDK，因此使用已安装的 **GNU 工具链**（`stable-x86_64-pc-windows-gnu`，rustup 默认）编译：

- 往 rustup 的 `stable-x86_64-pc-windows-gnu/.../bin/self-contained/` 目录补充了 MSYS2 binutils 的
  `as.exe`、`dlltool.exe`、`windres.exe`、`ar.exe`、`ranlib.exe` 及依赖 DLL（`libz-1.dll`、`libzstd.dll`、`libintl-8.dll`、`libiconv-2.dll`），替换了原先缺少汇编器的 `dlltool`。
- `windres` 需要 C 预处理器 `gcc`；`src-tauri/../.toolchain/gcc-shim` 编译出的 `gcc.exe` 只做最简单的预处理（去掉 `#pragma` 行），放在同一目录供 `windres` 调用。
- `scripts/tauri.mjs` 是 `pnpm tauri` 的包装：启动 Tauri CLI 前把工具链的 `self-contained` 目录与 `~/.cargo/bin` 前置进 `PATH`（cargo 的 `[env] PATH` 对 rustc 子进程不生效）。因此直接 `pnpm tauri dev` / `pnpm tauri build` 即可，无需手动改 PATH。
- `src-tauri/Cargo.toml` 中 `crate-type = ["rlib"]`（GNU ld 无法链接脚手架默认的 `cdylib`）。
- `.toolchain/gcc-shim` 是上面 `gcc.exe` 的源码。

> 如果以后安装了 Visual Studio Build Tools + Windows SDK，可切回 `rustup default stable-x86_64-pc-windows-msvc`，届时 `scripts/tauri.mjs` 的 PATH 前置与 `gcc.exe` shim 都可以不要（GNU 版 `src-tauri/Cargo.toml` 的 `crate-type` 可保留）。

## 开发 / 运行

```bash
pnpm install
pnpm tauri dev        # 开发模式（Vite HMR + Rust debug）
pnpm tauri build      # 发布构建与安装包（NSIS / MSI），产物在 src-tauri/target/release/
```

命令行参数：`snaplite.exe --capture` 启动后立即截图（也可对已运行实例执行，用于脚本/快捷方式调用）；`snaplite.exe --pin-clipboard` 把剪贴板图片贴到屏幕。

自测辅助（调试用环境变量与脚本）：

```bash
# SNAPLITE_SHOW_IN_CAPTURE=1 让遮罩窗口可被系统截屏捕获（自动 UI 测试时观察遮罩用；正常使用不要设置）
SNAPLITE_SHOW_IN_CAPTURE=1 src-tauri/target/debug/snaplite.exe --capture
powershell -File scripts/shot.ps1 -Out .dev/shot.png [-X -Y -W -H]
powershell -File scripts/input.ps1 -Script "move 300 300; down; move 900 700 12; up; key enter"
powershell -Sta -File scripts/clip.ps1 -Out .dev/clip.png
```

## 已知限制 / 后续可做

- 跨显示器选区暂不支持（选区限定在单个显示器内；多屏时每个屏独立遮罩）
- 抓屏走 GDI BitBlt（对绝大多数桌面内容有效；HDR / 受保护内容会偏暗或抓不到）
- 标注完成后不能再次选中/编辑单个图形（可撤销重做或橡皮擦删除）
- 热键暂不可在界面中自定义；设置页、截图历史、开机自启为后续里程碑
