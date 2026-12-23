//! Typst to editable PowerPoint, in the browser.
//!
//! Wraps the exporter of the TJC-LP Typst fork (`typst-pptx`) for Studio: the
//! page hands over fonts, built-in packages (.tar.gz) and the project's files,
//! and gets back the .pptx bytes. Text, tables, charts and equations come out
//! as native, editable PowerPoint objects.
//!
//! The document is compiled again here (by the fork's Typst 0.15.1), apart
//! from the compiler that draws Studio's preview.

use std::collections::HashMap;
use std::io::Read;
use std::sync::Mutex;

use typst::diag::{FileError, FileResult, PackageError, Severity, SourceDiagnostic};
use typst::foundations::{Bytes, Datetime, Dict, Duration, IntoValue};
use typst::syntax::{FileId, RootedPath, Source, VirtualPath, VirtualRoot};
use typst::text::{Font, FontBook};
use typst::utils::LazyHash;
use typst::{Library, LibraryExt, World};
use typst_layout::PagedDocument;
use typst_pptx::PptxOptions;
use wasm_bindgen::prelude::*;

/// What the page sets up once (fonts, packages) and per export (files).
#[wasm_bindgen]
pub struct Exporter {
    fonts: Vec<Font>,
    packages: HashMap<String, Vec<u8>>,
    files: HashMap<String, Bytes>,
    warnings: Vec<Diag>,
}

#[derive(Clone)]
struct Diag {
    severity: &'static str,
    message: String,
    hints: Vec<String>,
}

impl Default for Exporter {
    fn default() -> Self {
        Self::new()
    }
}

#[wasm_bindgen]
impl Exporter {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Exporter {
        Exporter { fonts: Vec::new(), packages: HashMap::new(), files: HashMap::new(), warnings: Vec::new() }
    }

    /// Adds a font file (TTF, OTF or a collection). Returns how many faces it holds.
    pub fn add_font(&mut self, data: Vec<u8>) -> usize {
        let before = self.fonts.len();
        self.fonts.extend(Font::iter(Bytes::new(data)));
        self.fonts.len() - before
    }

    /// Adds a package archive as packages.typst.org serves it, under
    /// "namespace/name-version" (e.g. "preview/touying-0.8.1").
    pub fn add_package(&mut self, key: String, targz: Vec<u8>) {
        self.packages.insert(key, targz);
    }

    /// Adds or replaces a project file, by its path in the project ("main.typ", "img/a.png").
    pub fn set_file(&mut self, path: String, data: Vec<u8>) {
        self.files.insert(path.trim_start_matches('/').to_string(), Bytes::new(data));
    }

    /// Forgets the project's files (fonts and packages stay).
    pub fn clear_files(&mut self) {
        self.files.clear();
    }

    /// Compiles `main` and exports the document as a .pptx.
    ///
    /// `today` is "YYYY-MM-DD" (for `datetime.today()`), `timestamp` the
    /// file's creation time in RFC 3339, `ppi` the resolution of what has to
    /// be a picture (curves, gradients, SVG images). Warnings are kept for
    /// [`Exporter::warnings`].
    pub fn export(&mut self, main: &str, today: &str, timestamp: &str, ppi: f64) -> Result<Vec<u8>, JsError> {
        self.export_native(main, today, timestamp, ppi).map_err(|e| JsError::new(&e))
    }

    /// The warnings of the last export, as JSON: [{severity, message, hints}].
    pub fn warnings(&self) -> String {
        let list: Vec<serde_json::Value> = self
            .warnings
            .iter()
            .map(|d| serde_json::json!({ "severity": d.severity, "message": d.message, "hints": d.hints }))
            .collect();
        serde_json::Value::Array(list).to_string()
    }
}

impl Exporter {
    /// [`Exporter::export`] with a plain error, usable outside the browser.
    pub fn export_native(&mut self, main: &str, today: &str, timestamp: &str, ppi: f64) -> Result<Vec<u8>, String> {
        self.warnings.clear();
        let main_path = main.trim_start_matches('/');
        if !self.files.contains_key(main_path) {
            return Err(format!("{main_path} isn't in the project"));
        }
        let main_id = project_id(main_path).map_err(|e| format!("{main_path}: {e}"))?;
        let world = StudioWorld::new(self, main_id, today);

        let warned = typst::compile::<PagedDocument>(&world);
        self.warnings.extend(warned.warnings.iter().map(diag));
        let document = warned.output.map_err(|errors| describe(&errors))?;

        let options = PptxOptions {
            timestamp: Some(timestamp.to_string()),
            pixel_per_pt: if ppi > 0.0 { ppi / 72.0 } else { PptxOptions::default().pixel_per_pt },
            pages: None,
        };
        let exported = typst_pptx::export(&document, &options);
        self.warnings.extend(exported.warnings.iter().map(diag));
        exported.output.map_err(|errors| describe(&errors))
    }
}

fn diag(d: &SourceDiagnostic) -> Diag {
    Diag {
        severity: if d.severity == Severity::Error { "error" } else { "warning" },
        message: d.message.to_string(),
        hints: d.hints.iter().map(|h| h.v.to_string()).collect(),
    }
}

fn describe(errors: &[SourceDiagnostic]) -> String {
    let mut out = String::new();
    for e in errors.iter().take(5) {
        if !out.is_empty() {
            out.push('\n');
        }
        out.push_str(&e.message);
        for hint in &e.hints {
            out.push_str("\n  hint: ");
            out.push_str(&hint.v);
        }
    }
    if errors.len() > 5 {
        out.push_str(&format!("\n(and {} more)", errors.len() - 5));
    }
    out
}

fn project_id(path: &str) -> Result<FileId, String> {
    let vpath = VirtualPath::new(format!("/{path}")).map_err(|e| format!("{e:?}"))?;
    Ok(RootedPath::new(VirtualRoot::Project, vpath).intern())
}

/// The `World` of one export.
struct StudioWorld<'a> {
    exporter: &'a Exporter,
    library: LazyHash<Library>,
    book: LazyHash<FontBook>,
    main: FileId,
    today: Option<Datetime>,
    unpacked: Mutex<HashMap<String, HashMap<String, Bytes>>>,
}

impl<'a> StudioWorld<'a> {
    fn new(exporter: &'a Exporter, main: FileId, today: &str) -> Self {
        // `sys.inputs.pptx`, as the fork's CLI sets it for a .pptx export.
        let mut inputs = Dict::new();
        inputs.insert("pptx".into(), "true".into_value());
        let library = Library::builder().with_inputs(inputs).build();
        let mut parts = today.split('-').map(|p| p.parse::<i64>().ok());
        let today = match (parts.next().flatten(), parts.next().flatten(), parts.next().flatten()) {
            (Some(y), Some(m), Some(d)) => Datetime::from_ymd(y as i32, m as u8, d as u8),
            _ => None,
        };
        Self {
            exporter,
            library: LazyHash::new(library),
            book: LazyHash::new(FontBook::from_fonts(&exporter.fonts)),
            main,
            today,
            unpacked: Mutex::new(HashMap::new()),
        }
    }

    fn package_file(&self, key: &str, path: &str) -> Option<Bytes> {
        let mut unpacked = self.unpacked.lock().unwrap();
        if !unpacked.contains_key(key) {
            let targz = self.exporter.packages.get(key)?;
            unpacked.insert(key.to_string(), untar(targz)?);
        }
        unpacked.get(key)?.get(path).cloned()
    }
}

/// The files of a .tar.gz archive, by path.
fn untar(targz: &[u8]) -> Option<HashMap<String, Bytes>> {
    let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(targz));
    let mut files = HashMap::new();
    for entry in archive.entries().ok()? {
        let mut entry = entry.ok()?;
        if !entry.header().entry_type().is_file() {
            continue;
        }
        let path = entry.path().ok()?.to_string_lossy().trim_start_matches("./").to_string();
        let mut data = Vec::new();
        entry.read_to_end(&mut data).ok()?;
        files.insert(path, Bytes::new(data));
    }
    Some(files)
}

impl World for StudioWorld<'_> {
    fn library(&self) -> &LazyHash<Library> {
        &self.library
    }

    fn book(&self) -> &LazyHash<FontBook> {
        &self.book
    }

    fn main(&self) -> FileId {
        self.main
    }

    fn source(&self, id: FileId) -> FileResult<Source> {
        let bytes = self.file(id)?;
        let text = std::str::from_utf8(&bytes).map_err(|_| FileError::InvalidUtf8)?;
        Ok(Source::new(id, text.trim_start_matches('\u{feff}').to_string()))
    }

    fn file(&self, id: FileId) -> FileResult<Bytes> {
        let path = id.vpath().get_without_slash();
        match id.root() {
            VirtualRoot::Project => self
                .exporter
                .files
                .get(path)
                .cloned()
                .ok_or_else(|| FileError::NotFound(path.into())),
            VirtualRoot::Package(spec) => {
                let key = format!("{}/{}-{}", spec.namespace, spec.name, spec.version);
                if !self.exporter.packages.contains_key(&key) {
                    return Err(FileError::Package(PackageError::NotFound(spec.clone())));
                }
                self.package_file(&key, path).ok_or_else(|| FileError::NotFound(path.into()))
            }
        }
    }

    fn font(&self, index: usize) -> Option<Font> {
        self.exporter.fonts.get(index).cloned()
    }

    fn today(&self, _offset: Option<Duration>) -> Option<Datetime> {
        self.today
    }
}
