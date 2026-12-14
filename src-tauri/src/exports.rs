use std::{
    io::{ErrorKind, Write},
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

#[cfg(test)]
mod tests {
    use super::*;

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
