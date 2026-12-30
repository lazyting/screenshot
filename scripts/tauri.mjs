#!/usr/bin/env node
// Runs the Tauri CLI with this machine's GNU Rust toolchain on PATH.
//
// Why: SnapLite is built with rustup's `stable-x86_64-pc-windows-gnu` toolchain (no Visual Studio /
// Windows SDK on this machine). GNU `dlltool`, `windres`, `as`, `ar` and the tiny `gcc.exe`
// preprocessor shim live in rust-mingw's `self-contained` directory inside the toolchain, and
// `~/.cargo/bin` is not on the Windows PATH either. Cargo's `[env] PATH = { prepend = true }`
// does not propagate to rustc's child processes, so we prepend the directories here instead.
// Usage: pnpm tauri dev | pnpm tauri build | ...
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const home = os.homedir();
const toolchainDir = path.join(
  home,
  '.rustup',
  'toolchains',
  'stable-x86_64-pc-windows-gnu',
  'lib',
  'rustlib',
  'x86_64-pc-windows-gnu',
  'bin',
  'self-contained',
);
const cargoBinDir = path.join(home, '.cargo', 'bin');
// Only use the GNU toolchain dir when it carries our patch (gcc.exe shim); on a machine set up the
// standard MSVC way (see README "方案 A") it is simply skipped.
const extra = [cargoBinDir];
if (existsSync(path.join(toolchainDir, 'gcc.exe'))) extra.unshift(toolchainDir);

const env = { ...process.env, PATH: [...extra, process.env.PATH ?? ''].join(path.delimiter) };
const require = createRequire(import.meta.url);
const cli = require.resolve('@tauri-apps/cli/tauri.js');

const child = spawn(process.execPath, [cli, ...process.argv.slice(2)], { stdio: 'inherit', env });
child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
