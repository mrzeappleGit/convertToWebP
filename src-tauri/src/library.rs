//! Small, local named records. A bad file never prevents reading other records.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;

const MAX_BYTES: u64 = 4 * 1024 * 1024;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Record {
    id: String,
    version: u32,
    value: Value,
}

fn root() -> PathBuf {
    crate::settings_path().join("library")
}

fn directory(root: &Path, kind: &str) -> Result<PathBuf, String> {
    if !matches!(kind, "presets" | "workflows" | "kits" | "watches") {
        return Err("Unknown library.".into());
    }
    let dir = root.join(kind);
    for path in [root, dir.as_path()] {
        fs::create_dir_all(path).map_err(|e| e.to_string())?;
        let meta = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
        if !meta.is_dir() || meta.is_symlink() {
            return Err("Expected a local library directory.".into());
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if meta.file_attributes() & 0x400 != 0 {
                return Err("Library directories cannot be redirected.".into());
            }
        }
    }
    Ok(dir)
}

fn file(dir: &Path, id: &str) -> Result<PathBuf, String> {
    if id.is_empty()
        || id.len() > 96
        || !id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'_'))
        || matches!(id, "con" | "aux" | "nul" | "prn")
        || (id.len() == 4
            && (id.starts_with("com") || id.starts_with("lpt"))
            && id.as_bytes()[3].is_ascii_digit())
    {
        return Err("Invalid library ID.".into());
    }
    Ok(dir.join(format!("{id}.json")))
}

fn validate(version: u32, value: &Value) -> Result<(), String> {
    if version != 1 {
        return Err("Incompatible library version. Original preserved.".into());
    }
    let name = value
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if name.trim().is_empty() || name.chars().count() > 100 || name.chars().any(char::is_control) {
        return Err("Enter a name of up to 100 characters.".into());
    }
    Ok(())
}

fn read(path: &Path, id: &str) -> Result<Record, String> {
    let meta = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if !meta.is_file() || meta.len() > MAX_BYTES {
        return Err("Invalid library file.".into());
    }
    let data = fs::read(path).map_err(|e| e.to_string())?;
    let record: Record = serde_json::from_slice(&data).map_err(|e| e.to_string())?;
    if record.id != id {
        return Err("Incorrect library ID.".into());
    }
    validate(record.version, &record.value)?;
    Ok(record)
}

fn load(root: &Path, kind: &str, id: &str) -> Result<Record, String> {
    read(&file(&directory(root, kind)?, id)?, id)
}

fn list(root: &Path, kind: &str) -> Result<Vec<Record>, String> {
    let dir = directory(root, kind)?;
    let mut records = Vec::new();
    for entry in fs::read_dir(&dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name();
        let Some(id) = name.to_str().and_then(|s| s.strip_suffix(".json")) else {
            continue;
        };
        if let Ok(record) = file(&dir, id).and_then(|path| read(&path, id)) {
            records.push(record);
        }
    }
    Ok(records)
}

fn save(root: &Path, kind: &str, id: &str, version: u32, value: &Value) -> Result<(), String> {
    validate(version, value)?;
    let dir = directory(root, kind)?;
    let path = file(&dir, id)?;
    let data = serde_json::to_vec(&Record {
        id: id.into(),
        version,
        value: value.clone(),
    })
    .map_err(|e| e.to_string())?;
    if data.len() as u64 > MAX_BYTES {
        return Err("Library item exceeds 4 MiB.".into());
    }
    let mut tmp = NamedTempFile::new_in(&dir).map_err(|e| e.to_string())?;
    tmp.write_all(&data).map_err(|e| e.to_string())?;
    tmp.as_file().sync_all().map_err(|e| e.to_string())?;
    match fs::symlink_metadata(&path) {
        Ok(_) => {
            read(&path, id)?;
            tmp.persist(&path).map_err(|e| e.to_string())?;
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            tmp.persist_noclobber(&path).map_err(|e| e.to_string())?;
        }
        Err(e) => return Err(e.to_string()),
    }
    Ok(())
}

fn delete(root: &Path, kind: &str, id: &str) -> Result<(), String> {
    let path = file(&directory(root, kind)?, id)?;
    read(&path, id)?;
    fs::remove_file(path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn save_record(
    kind: String,
    id: String,
    version: u32,
    value: Value,
) -> Result<(), String> {
    save(&root(), &kind, &id, version, &value)
}

#[tauri::command]
pub async fn list_records(kind: String) -> Result<Vec<Record>, String> {
    list(&root(), &kind)
}

#[tauri::command]
pub async fn load_record(kind: String, id: String) -> Result<Record, String> {
    load(&root(), &kind, &id)
}

#[tauri::command]
pub async fn delete_record(kind: String, id: String) -> Result<(), String> {
    delete(&root(), &kind, &id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn library_roundtrip_atomic_edit_namespace_and_delete() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let data = json!({"name": "Square", "tool": "crop", "options": {"aspect": "1:1"}});
        save(root, "presets", "item", 1, &data).unwrap();
        assert_eq!(list(root, "presets").unwrap()[0].value, data);
        assert_eq!(load(root, "presets", "item").unwrap().id, "item");
        assert!(list(root, "kits").unwrap().is_empty());
        let edit = json!({"name":"Changed"});
        save(root, "workflows", "item", 1, &edit).unwrap();
        assert!(save(root, "workflows", "item", 1, &json!({"name":" "})).is_err());
        assert_eq!(load(root, "workflows", "item").unwrap().value, edit);
        save(root, "workflows", "item", 1, &json!({"name":"Next"})).unwrap();
        assert_eq!(
            load(root, "workflows", "item").unwrap().value["name"],
            "Next"
        );
        delete(root, "workflows", "item").unwrap();
        assert!(list(root, "workflows").unwrap().is_empty());
        assert_eq!(load(root, "presets", "item").unwrap().value, data);
    }

    #[test]
    fn library_preserves_unknown_versions_and_bad_json() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let data = json!({"name":"Current"});
        save(root, "kits", "valid", 1, &data).unwrap();
        for (id, raw) in [
            (
                "future",
                r#"{"id":"future","version":2,"value":{"name":"Future"}}"#,
            ),
            ("bad", "oops"),
        ] {
            let file = root.join("kits").join(format!("{id}.json"));
            fs::write(&file, raw).unwrap();
            assert!(save(root, "kits", id, 1, &data).is_err());
            assert!(delete(root, "kits", id).is_err());
            assert_eq!(fs::read_to_string(file).unwrap(), raw);
        }
        assert_eq!(list(root, "kits").unwrap().len(), 1);
    }

    #[test]
    fn library_rejects_invalid_records_and_traversal() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let data = json!({"name":"Valid"});
        for id in ["", "../other", "sub/f", "CON", "con", ".", "a:b", "x\\f"] {
            assert!(save(root, "watches", id, 1, &data).is_err());
        }
        assert!(save(root, "../outside", "a", 1, &data).is_err());
        assert!(save(root, "watches", "item", 2, &data).is_err());
        assert!(save(root, "watches", "item", 1, &json!([])).is_err());
    }
}
