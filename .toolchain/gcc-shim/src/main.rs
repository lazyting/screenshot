// Minimal `gcc` preprocessor shim for GNU windres on machines without a C toolchain.
// Drops `#pragma` lines and emits the resource script unchanged.
use std::env;
use std::fs;
use std::io::Write;

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    if let Ok(tp) = env::var("TEMP") {
        if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(format!("{tp}\\gcc-shim.log")) {
            let _ = writeln!(f, "{args:?}");
        }
    }
    let mut out_path: Option<String> = None;
    let mut input: Option<String> = None;
    let mut i = 0;
    while i < args.len() {
        let a = &args[i];
        if a == "-o" && i + 1 < args.len() {
            out_path = Some(args[i + 1].clone());
            i += 2;
            continue;
        }
        if let Some(rest) = a.strip_prefix("-o") {
            if !rest.is_empty() {
                out_path = Some(rest.to_string());
                i += 1;
                continue;
            }
        }
        if !a.starts_with('-') && std::path::Path::new(a).is_file() {
            input = Some(a.clone());
        }
        i += 1;
    }
    let Some(input) = input else { eprintln!("gcc-shim: no input file"); std::process::exit(1) };
    let src = match fs::read_to_string(&input) { Ok(s) => s, Err(e) => { eprintln!("gcc-shim: {e}"); std::process::exit(1) } };
    let mut out = String::with_capacity(src.len());
    for line in src.lines() {
        let t = line.trim_start();
        if t.starts_with("#pragma") || t.starts_with("#include_next") { continue; }
        if let Some(rest) = t.strip_prefix("#include") {
            // best-effort: inline quoted includes found relative to the rc file's directory
            let name = rest.trim().trim_matches(|c| c == '"' || c == '<' || c == '>');
            let cand = std::path::Path::new(&input).parent().unwrap_or(std::path::Path::new(".")).join(name);
            if let Ok(inc) = fs::read_to_string(&cand) { out.push_str(&inc); out.push('\n'); }
            continue;
        }
        out.push_str(line);
        out.push('\n');
    }
    match out_path {
        Some(p) => { if let Err(e) = fs::write(&p, out) { eprintln!("gcc-shim: {e}"); std::process::exit(1) } }
        None => { print!("{out}"); }
    }
}
