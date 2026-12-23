//! Try the exporter outside the browser:
//!   cargo run --release --example export -- <studio build dir> <project dir> <main.typ> <out.pptx>
//! Fonts come from <studio build>/fonts (and fonts/extra), packages from
//! <studio build>/packages/preview, project files from <project dir>.
use std::path::Path;

use studio_pptx::Exporter;

fn walk(dir: &Path, base: &Path, out: &mut Vec<(String, Vec<u8>)>) {
    for entry in std::fs::read_dir(dir).unwrap().flatten() {
        let p = entry.path();
        if p.is_dir() {
            walk(&p, base, out);
        } else {
            let rel = p.strip_prefix(base).unwrap().to_string_lossy().replace('\\', "/");
            out.push((rel, std::fs::read(&p).unwrap()));
        }
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let [_, built, project, main, out] = &args[..] else {
        eprintln!("usage: export <studio build dir> <project dir> <main.typ> <out.pptx>");
        std::process::exit(2);
    };
    let built = Path::new(built);
    let mut ex = Exporter::new();
    let mut faces = 0;
    for dir in ["fonts", "fonts/extra"] {
        for entry in std::fs::read_dir(built.join(dir)).unwrap().flatten() {
            let p = entry.path();
            if matches!(p.extension().and_then(|e| e.to_str()), Some("ttf" | "otf")) {
                faces += ex.add_font(std::fs::read(&p).unwrap());
            }
        }
    }
    let mut packages = 0;
    for entry in std::fs::read_dir(built.join("packages/preview")).unwrap().flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if let Some(stem) = name.strip_suffix(".tar.gz") {
            ex.add_package(format!("preview/{stem}"), std::fs::read(entry.path()).unwrap());
            packages += 1;
        }
    }
    let mut files = Vec::new();
    walk(Path::new(project), Path::new(project), &mut files);
    for (path, data) in files {
        ex.set_file(path, data);
    }
    let started = std::time::Instant::now();
    match ex.export_native(main, "2026-12-22", "2026-12-22T12:00:00Z", 192.0) {
        Ok(bytes) => {
            std::fs::write(out, &bytes).unwrap();
            println!("{faces} font faces, {packages} packages; wrote {out} ({} KB) in {:.1}s", bytes.len() / 1024, started.elapsed().as_secs_f64());
        }
        Err(e) => {
            eprintln!("export failed: {e}");
            std::process::exit(1);
        }
    }
    println!("warnings: {}", ex.warnings());
}
