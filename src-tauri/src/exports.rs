use std::{
    io::{ErrorKind, Read, Write},
    path::Path,
};
use tempfile::NamedTempFile;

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
    let mut file = NamedTempFile::new_in(target.parent().ok_or("Choose a destination.")?)
        .map_err(|e| e.to_string())?;
    file.write_all(content.as_bytes())
        .map_err(|e| e.to_string())?;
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
