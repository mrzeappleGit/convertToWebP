use base64::{engine::general_purpose::STANDARD, Engine};
use std::{
    io::{ErrorKind, Read, Write},
    path::Path,
};
use tempfile::NamedTempFile;

pub(super) const DOCUMENT_LIMIT: u64 = 64 * 1024 * 1024;

fn read_exact_file(file: impl Read, size: u64) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::with_capacity(size as usize);
    file.take(size + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 != size {
        return Err("File size changed while reading. Open it again.".into());
    }
    Ok(bytes)
}

pub(super) fn read_bytes(path: &Path, limit: u64) -> Result<Vec<u8>, String> {
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let info = file.metadata().map_err(|e| e.to_string())?;
    let max = limit.min(DOCUMENT_LIMIT);
    if !info.is_file() || info.len() > max {
        return Err(format!("Choose a regular file up to {max} bytes."));
    }
    read_exact_file(file, info.len())
}

#[tauri::command]
pub async fn read_document(
    path: String,
    limit: u64,
    job: Option<String>,
) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(id) = &job {
            crate::queue::check(id)?;
        }
        read_bytes(Path::new(&path), limit)
    })
    .await
    .map_err(|e| e.to_string())?
    .map(tauri::ipc::Response::new)
}

#[tauri::command]
pub async fn publish_document(request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let encoded = request
        .headers()
        .get("x-document-path")
        .ok_or("Missing destination.")?;
    let path = String::from_utf8(
        STANDARD
            .decode(encoded)
            .map_err(|_| "Invalid destination.")?,
    )
    .map_err(|_| "Invalid destination.")?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected binary document.".into());
    };
    if bytes.len() as u64 > DOCUMENT_LIMIT {
        return Err("Documents must be 64 MiB or smaller.".into());
    }
    let bytes = bytes.clone();
    let job = request
        .headers()
        .get("x-queue-job")
        .map(|v| v.to_str().map(str::to_owned).map_err(|e| e.to_string()))
        .transpose()?;
    tauri::async_runtime::spawn_blocking(move || {
        let Some(id) = job else {
            return write_bytes(Path::new(&path), &bytes);
        };
        let target = Path::new(&path);
        let mut file = crate::media::stage(target)?;
        file.write_all(&bytes).map_err(|e| e.to_string())?;
        crate::queue::publish(&id, file, target)
    })
    .await
    .map_err(|e| e.to_string())?
}

pub fn publish(mut file: NamedTempFile, target: &Path) -> Result<String, String> {
    let stem = target.file_stem().ok_or("Choose a filename.")?;
    let mut candidate = target.to_owned();
    let mut number = 2u64;
    loop {
        match file.persist_noclobber(&candidate) {
            Ok(_) => return Ok(candidate.to_string_lossy().into_owned()),
            Err(error) if error.error.kind() == ErrorKind::AlreadyExists => {
                file = error.file;
                let mut name = stem.to_owned();
                name.push(format!(" ({number})"));
                if let Some(extension) = target.extension() {
                    name.push(".");
                    name.push(extension);
                }
                candidate = target.with_file_name(name);
                number += 1;
            }
            Err(error) => return Err(error.error.to_string()),
        }
    }
}

fn write_text(target: &Path, content: &str) -> Result<String, String> {
    write_bytes(target, content.as_bytes())
}

fn write_bytes(target: &Path, bytes: &[u8]) -> Result<String, String> {
    let mut file = NamedTempFile::new_in(target.parent().ok_or("Choose a destination.")?)
        .map_err(|e| e.to_string())?;
    file.write_all(bytes).map_err(|e| e.to_string())?;
    publish(file, target)
}

#[tauri::command]
pub async fn save_text(path: String, content: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || write_text(Path::new(&path), &content))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn read_utf8(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || read_code_text(Path::new(&path)))
        .await
        .map_err(|e| e.to_string())?
}

fn read_code_text(path: &Path) -> Result<String, String> {
    const LIMIT: u64 = 1024 * 1024;
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    file.take(LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > LIMIT {
        return Err("Choose a code file up to 1 MiB.".into());
    }
    let mut text = String::from_utf8(bytes).map_err(|_| "Choose a UTF-8 text file.")?;
    if text.starts_with('\u{feff}') {
        text.replace_range(..'\u{feff}'.len_utf8(), "");
    }
    Ok(text)
}

#[tauri::command]
pub async fn read_json(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || read_json_text(Path::new(&path)))
        .await
        .map_err(|e| e.to_string())?
}

fn read_json_text(path: &Path) -> Result<String, String> {
    let mut text = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
    if text.starts_with('\u{feff}') {
        text.replace_range(..'\u{feff}'.len_utf8(), "");
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn document_limits_and_short_reads() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("data.pdf");
        std::fs::write(&path, [0, 255, 1]).unwrap();
        assert_eq!(read_bytes(&path, 3).unwrap(), [0, 255, 1]);
        assert!(read_bytes(&path, 2).is_err());
        assert!(read_exact_file(&[0u8, 1][..], 3).is_err());
        assert!(read_exact_file(&[0u8, 1][..], 1).is_err());
        std::fs::File::create(&path)
            .unwrap()
            .set_len(DOCUMENT_LIMIT + 1)
            .unwrap();
        assert!(read_bytes(&path, u64::MAX).is_err());
    }

    #[test]
    fn simultaneous_binary_exports_do_not_overwrite() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("café.pdf");
        std::fs::write(&target, [0]).unwrap();
        let barrier = std::sync::Barrier::new(2);
        std::thread::scope(|scope| {
            let write = |b| {
                barrier.wait();
                let saved = write_bytes(&target, &[0xff, b]).unwrap();
                assert_eq!(std::fs::read(saved).unwrap(), [0xff, b]);
            };
            scope.spawn(move || write(1));
            scope.spawn(move || write(2));
        });
        assert_eq!(std::fs::read(&target).unwrap(), [0]);
        assert_eq!(dir.path().read_dir().unwrap().count(), 3);
    }

    #[test]
    fn code_drafts_strip_one_bom_and_reject_invalid_or_oversize_utf8() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("input.js");
        let source = "const word = 'café';\r\n";
        std::fs::write(&path, format!("\u{feff}{source}")).unwrap();
        assert_eq!(read_code_text(&path).unwrap(), source);
        std::fs::write(&path, [0xff]).unwrap();
        assert!(read_code_text(&path).unwrap_err().contains("UTF-8"));
        std::fs::File::create(&path)
            .unwrap()
            .set_len(1024 * 1024 + 1)
            .unwrap();
        assert!(read_code_text(&path).unwrap_err().contains("1 MiB"));
    }

    #[test]
    fn reads_utf8_json_without_changing_its_tokens() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("input.json");
        let source = r#"{"café":9007199254740993,"café":"\u00e9"}"#;
        std::fs::write(&path, source).unwrap();
        assert_eq!(read_json_text(&path).unwrap(), source);
        std::fs::write(&path, format!("\u{feff}{source}")).unwrap();
        assert_eq!(read_json_text(&path).unwrap(), source);
        std::fs::write(&path, [0xff]).unwrap();
        assert!(read_json_text(&path).is_err());
    }

    #[test]
    fn concurrent_exports_preserve_original() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("data.txt");
        std::fs::write(&target, "keep").unwrap();
        let barrier = std::sync::Barrier::new(2);
        std::thread::scope(|scope| {
            let write = |content: &str| {
                barrier.wait();
                let saved = write_text(&target, content).unwrap();
                assert_eq!(std::fs::read_to_string(saved).unwrap(), content);
            };
            scope.spawn(move || write("alpha"));
            scope.spawn(move || write("β"));
        });
        assert_eq!(std::fs::read_to_string(target).unwrap(), "keep");
        assert_eq!(dir.path().read_dir().unwrap().count(), 3);
    }
}
