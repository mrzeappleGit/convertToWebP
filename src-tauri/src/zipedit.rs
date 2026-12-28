use crate::{
    exports::publish,
    queue::{stamp_with_links, SourceStamp},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use image::{ImageDecoder, ImageFormat, ImageReader};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs::File,
    io::{BufReader, BufWriter, Cursor, ErrorKind, Read, Seek, Write},
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;
use zip::{write::SimpleFileOptions, DateTime, ZipArchive, ZipWriter};

type Result<T> = std::result::Result<T, String>;
type Archive = ZipArchive<BufReader<File>>;

const MAX_ADDED: usize = 10_000;
const MAX_IMAGE: u64 = 128 * 1024 * 1024;

#[derive(Serialize)]
pub struct Entry {
    index: usize,
    name: String,
    size: u64,
}

#[derive(Serialize)]
pub struct Listing {
    source: SourceStamp,
    entries: Vec<Entry>,
}

/// A file on disk and the name it gets inside the zip.
#[derive(Serialize, Deserialize)]
pub struct Added {
    name: String,
    path: PathBuf,
    size: u64,
}

#[derive(Serialize)]
pub struct Saved {
    path: String,
    previous: Option<String>,
}

fn text(error: impl std::fmt::Display) -> String {
    error.to_string()
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(text)?
}

/// Files that macOS and Windows leave behind. They can hold a thumbnail of a
/// photo that was removed, so they are neither shown nor saved.
fn is_clutter(name: &str) -> bool {
    let file = name.rsplit('/').next().unwrap_or_default();
    name.starts_with("__MACOSX/")
        || file.starts_with("._")
        || [".ds_store", "thumbs.db", "desktop.ini"].contains(&file.to_lowercase().as_str())
}

fn open(path: &Path) -> Result<Archive> {
    let file = File::open(path).map_err(text)?;
    let mut zip = ZipArchive::new(BufReader::new(file))
        .map_err(|e| format!("This zip could not be opened. {e}"))?;
    if zip.has_duplicate_names() {
        return Err("This zip holds two files with the same name, so it can't be edited safely.".into());
    }
    for index in 0..zip.len() {
        if zip.by_index_raw(index).map_err(text)?.encrypted() {
            return Err("This zip is password-protected. Remove the password and open it again.".into());
        }
    }
    Ok(zip)
}

/// Some older Windows tools separate folders with a backslash.
fn entry_name(zip: &Archive, index: usize) -> Result<String> {
    let name = zip.name_for_index(index).ok_or("Missing zip entry.")?;
    Ok(name.map_err(text)?.replace('\\', "/"))
}

#[tauri::command]
pub async fn open_zip(path: String) -> Result<Listing> {
    blocking(move || {
        let path = Path::new(&path);
        let source = stamp_with_links(path)?.0;
        let mut zip = open(path)?;
        let mut entries = Vec::with_capacity(zip.len());
        for index in 0..zip.len() {
            let name = entry_name(&zip, index)?;
            if !is_clutter(&name) {
                let size = zip.by_index_raw(index).map_err(text)?.size();
                entries.push(Entry { index, name, size });
            }
        }
        Ok(Listing { source, entries })
    })
    .await
}

#[tauri::command]
pub async fn pick_files(app: tauri::AppHandle, title: String) -> Vec<String> {
    use tauri_plugin_dialog::DialogExt;
    app.dialog()
        .file()
        .set_title(title)
        .blocking_pick_files()
        .unwrap_or_default()
        .into_iter()
        .map(|p| p.to_string())
        .collect()
}

fn collect(path: PathBuf, prefix: &str, found: &mut Vec<Added>) -> Result<()> {
    let file_name = path.file_name().ok_or("Choose a folder, not a whole drive.")?;
    let file_name = file_name
        .to_str()
        .ok_or_else(|| format!("This name can't be stored in a zip: {}", path.display()))?;
    let name = format!("{prefix}{file_name}");
    let info = path.symlink_metadata().map_err(|e| format!("{}: {e}", path.display()))?;
    if info.is_dir() {
        let mut inside = std::fs::read_dir(&path)
            .and_then(|items| items.map(|item| Ok(item?.path())).collect::<std::io::Result<Vec<_>>>())
            .map_err(|e| format!("{}: {e}", path.display()))?;
        inside.sort();
        for item in inside {
            collect(item, &format!("{name}/"), found)?;
        }
    } else if info.is_file() && !is_clutter(&name) {
        if found.len() == MAX_ADDED {
            return Err(format!("Add up to {MAX_ADDED} files at a time."));
        }
        found.push(Added { name, path, size: info.len() });
    }
    Ok(())
}

/// Lists the files to add for each chosen file or folder, subfolders included.
#[tauri::command]
pub async fn zip_additions(paths: Vec<PathBuf>) -> Result<Vec<Added>> {
    blocking(move || {
        let mut found = Vec::new();
        for path in paths {
            collect(path, "", &mut found)?;
        }
        Ok(found)
    })
    .await
}

fn thumbnail(source: impl Read) -> Result<String> {
    let mut bytes = Vec::new();
    source.take(MAX_IMAGE + 1).read_to_end(&mut bytes).map_err(text)?;
    if bytes.len() as u64 > MAX_IMAGE {
        return Err("This image is too large to preview.".into());
    }
    let reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format().map_err(text)?;
    let mut decoder = reader.into_decoder().map_err(text)?;
    let orientation = decoder.orientation().map_err(text)?;
    let mut image = image::DynamicImage::from_decoder(decoder).map_err(text)?.thumbnail(160, 160);
    image.apply_orientation(orientation);
    let mut png = Cursor::new(Vec::new());
    image.into_rgba8().write_to(&mut png, ImageFormat::Png).map_err(text)?;
    Ok(format!("data:image/png;base64,{}", STANDARD.encode(png.into_inner())))
}

/// Previews a zip entry, or a file on disk when there is no index.
#[tauri::command]
pub async fn zip_thumbnail(path: PathBuf, index: Option<usize>) -> Result<String> {
    blocking(move || match index {
        Some(index) => {
            let file = File::open(path).map_err(text)?;
            let mut zip = ZipArchive::new(BufReader::new(file)).map_err(text)?;
            let entry = zip.by_index(index).map_err(text)?;
            thumbnail(entry)
        }
        None => thumbnail(File::open(path).map_err(text)?),
    })
    .await
}

/// The names a zip already uses. Letter case is ignored, as Windows and macOS do.
#[derive(Default)]
struct Names {
    files: HashSet<String>,
    folders: HashSet<String>,
}

impl Names {
    /// Returns false if the name is taken, or is a file here and a folder there.
    fn insert(&mut self, name: &str) -> bool {
        let name = name.to_lowercase();
        let mut free = true;
        for (slash, _) in name.match_indices('/') {
            free &= !self.files.contains(&name[..slash]);
            self.folders.insert(name[..slash].to_owned());
        }
        name.ends_with('/') || (free & !self.folders.contains(&name) & self.files.insert(name))
    }
}

/// Kept entries are copied as stored, so photos are never recompressed.
fn write_zip<W: Write + Seek>(
    zip: &mut Archive,
    out: W,
    removed: &HashSet<usize>,
    added: &[Added],
    modified: DateTime,
) -> Result<W> {
    let mut out = ZipWriter::new(out);
    out.set_raw_comment(zip.comment().into()).map_err(text)?;
    let mut names = Names::default();
    for index in 0..zip.len() {
        let name = entry_name(zip, index)?;
        if !removed.contains(&index) && !is_clutter(&name) {
            names.insert(&name);
            out.raw_copy_file(zip.by_index_raw(index).map_err(text)?).map_err(text)?;
        }
    }
    for Added { name, path, .. } in added {
        if name.contains('\\') || name.split('/').any(|part| matches!(part, "" | "." | "..")) {
            return Err(format!("This name can't be used in a zip: {name}"));
        }
        if is_clutter(name) {
            return Err(format!("{name} is a system file name, so it would be left out of the zip."));
        }
        if !names.insert(name) {
            return Err(format!("{name} has the same name as another file or folder in this zip."));
        }
        let failed = |e: std::io::Error| format!("Could not add {}: {e}", path.display());
        let mut file = File::open(path).map_err(failed)?;
        let size = file.metadata().map_err(failed)?.len();
        let options = SimpleFileOptions::default()
            .last_modified_time(modified)
            .large_file(size >> 31 != 0);
        out.start_file(name.as_str(), options).map_err(text)?;
        std::io::copy(&mut file, &mut out).map_err(failed)?;
    }
    out.finish().map_err(text)
}

/// Puts the new zip where the old one was, after moving the old one aside.
fn replace(file: NamedTempFile, source: &Path) -> Result<Saved> {
    let stem = source.file_stem().ok_or("Choose a filename.")?.to_string_lossy();
    let mut number = 1;
    let previous = loop {
        let suffix = if number == 1 { String::new() } else { format!(" ({number})") };
        let candidate = source.with_file_name(format!("{stem} (previous){suffix}.zip"));
        match crate::rename_noreplace(source, &candidate) {
            Ok(()) => break candidate,
            Err(e) if e.kind() == ErrorKind::AlreadyExists => number += 1,
            Err(e) => return Err(format!("The zip was not changed. {e}")),
        }
    };
    if let Err(e) = file.persist_noclobber(source) {
        return Err(match crate::rename_noreplace(&previous, source) {
            Ok(()) => format!("The zip was not changed. {}", e.error),
            Err(_) => format!("Could not save. Your zip is now at {}. {}", previous.display(), e.error),
        });
    }
    Ok(Saved {
        path: source.to_string_lossy().into_owned(),
        previous: Some(previous.to_string_lossy().into_owned()),
    })
}

fn save(
    source: &SourceStamp,
    target: Option<&Path>,
    removed: &HashSet<usize>,
    added: &[Added],
    modified: DateTime,
) -> Result<Saved> {
    let path = Path::new(&source.path);
    let unchanged = || match stamp_with_links(path) {
        Ok((now, _)) if now == *source => Ok(()),
        _ => Err("This zip changed after you opened it. Open it again.".to_string()),
    };
    unchanged()?;
    let mut zip = open(path)?;
    let folder = target.unwrap_or(path).parent().ok_or("Choose a destination.")?;
    let mut file = NamedTempFile::new_in(folder).map_err(text)?;
    write_zip(&mut zip, BufWriter::new(&mut file), removed, added, modified)?
        .flush()
        .map_err(text)?;
    drop(zip);
    // The new zip must open before it takes the old one's place.
    open(file.path())?;
    #[cfg(unix)]
    file.as_file()
        .set_permissions(std::fs::metadata(path).map_err(text)?.permissions())
        .map_err(text)?;
    unchanged()?;
    match target {
        Some(target) => Ok(Saved { path: publish(file, target)?, previous: None }),
        None => replace(file, path),
    }
}

/// Saves to a new file, or updates the opened zip when there is no target.
/// `modified` is the local date and time for added files.
#[tauri::command]
pub async fn save_zip(
    source: SourceStamp,
    target: Option<PathBuf>,
    removed: HashSet<usize>,
    added: Vec<Added>,
    modified: (u16, u8, u8, u8, u8, u8),
) -> Result<Saved> {
    blocking(move || {
        let (year, month, day, hour, minute, second) = modified;
        let modified =
            DateTime::from_date_and_time(year, month, day, hour, minute, second).map_err(text)?;
        save(&source, target.as_deref(), &removed, &added, modified)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn when() -> DateTime {
        DateTime::from_date_and_time(2026, 12, 28, 9, 30, 0).unwrap()
    }

    /// Press/Web/Jane.jpg, Press/Print/Jane.jpg, Press/Web/Sam.jpg and a Mac leftover.
    fn press(dir: &Path) -> PathBuf {
        let path = dir.join("Press.zip");
        let mut zip = ZipWriter::new(File::create(&path).unwrap());
        zip.set_comment("Approved").unwrap();
        zip.add_directory("Press/Web/", SimpleFileOptions::default()).unwrap();
        for name in ["Press/Web/Jane.jpg", "Press/Print/Jane.jpg", "Press/Web/Sam.jpg", "__MACOSX/Press/Web/._Jane.jpg"] {
            zip.start_file(name, SimpleFileOptions::default().last_modified_time(when())).unwrap();
            zip.write_all(name.as_bytes()).unwrap();
        }
        zip.finish().unwrap();
        path
    }

    fn contents(path: &Path) -> Vec<(String, String)> {
        let mut zip = open(path).unwrap();
        (0..zip.len())
            .map(|i| {
                let mut body = String::new();
                let mut entry = zip.by_index(i).unwrap();
                entry.read_to_string(&mut body).unwrap();
                (entry.name().unwrap().into_owned(), body)
            })
            .collect()
    }

    fn pair(name: &str, body: &str) -> (String, String) {
        (name.into(), body.into())
    }

    #[test]
    fn updates_in_place_and_keeps_the_previous_zip() {
        let dir = tempfile::tempdir().unwrap();
        let zip = press(dir.path());
        let before = fs::read(&zip).unwrap();
        let photo = dir.path().join("new.jpg");
        fs::write(&photo, "new photo").unwrap();
        let add = |name: &str| Added { name: name.into(), path: photo.clone(), size: 9 };

        // Replaces Web/Jane, removes Sam and adds Lee in a new folder.
        let stamp = stamp_with_links(&zip).unwrap().0;
        let added = [add("Press/Web/Jane.jpg"), add("Press/Web/Lee/Lee.jpg")];
        let saved = save(&stamp, None, &HashSet::from([1, 3]), &added, when()).unwrap();
        assert_eq!(contents(&zip), [
            pair("Press/Web/", ""),
            pair("Press/Print/Jane.jpg", "Press/Print/Jane.jpg"),
            pair("Press/Web/Jane.jpg", "new photo"),
            pair("Press/Web/Lee/Lee.jpg", "new photo"),
        ]);
        let mut updated = open(&zip).unwrap();
        assert_eq!(updated.comment(), b"Approved");
        for index in [1, 2] {
            assert_eq!(updated.by_index(index).unwrap().last_modified(), Some(when()));
        }
        assert_eq!(fs::read(saved.previous.unwrap()).unwrap(), before);

        // The opened zip has changed on disk, so its old listing can't be saved.
        assert!(save(&stamp, None, &HashSet::new(), &[], when()).is_err());
        let stamp = stamp_with_links(&zip).unwrap().0;
        let saved = save(&stamp, None, &HashSet::from([1]), &[], when()).unwrap();
        assert!(saved.previous.unwrap().ends_with("Press (previous) (2).zip"));
    }

    #[test]
    fn a_failed_save_leaves_the_folder_as_it_was() {
        let dir = tempfile::tempdir().unwrap();
        let zip = press(dir.path());
        let before = fs::read(&zip).unwrap();
        let stamp = stamp_with_links(&zip).unwrap().0;
        let photo = dir.path().join("new.jpg");
        fs::write(&photo, "x").unwrap();
        for (name, path) in [
            ("press/web/JANE.jpg", &photo),
            ("../evil.jpg", &photo),
            ("/evil.jpg", &photo),
            ("a\\evil.jpg", &photo),
            ("press/WEB", &photo),
            ("Press/Thumbs.db", &photo),
            ("Press/Web/Sam.jpg/Lee.jpg", &photo),
            ("Press/gone.jpg", &dir.path().join("gone.jpg")),
        ] {
            let added = [Added { name: name.into(), path: path.clone(), size: 1 }];
            assert!(save(&stamp, None, &HashSet::new(), &added, when()).is_err(), "{name}");
        }
        assert_eq!(fs::read(&zip).unwrap(), before);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);

        let copy = save(&stamp, Some(&zip), &HashSet::new(), &[], when()).unwrap();
        assert!(copy.path.ends_with("Press (2).zip"));
        assert_eq!(fs::read(&zip).unwrap(), before);
    }

    #[test]
    fn adds_folders_with_their_subfolders_but_not_clutter() {
        let dir = tempfile::tempdir().unwrap();
        let person = dir.path().join("Lee Park");
        fs::create_dir_all(person.join("Print")).unwrap();
        for name in ["Print/Lee.tif", "Lee.jpg", ".DS_Store", "._Lee.jpg", "Thumbs.db", "DS_Store"] {
            fs::write(person.join(name), "x").unwrap();
        }
        let mut found = Vec::new();
        collect(person, "", &mut found).unwrap();
        let names: Vec<_> = found.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(names, ["Lee Park/DS_Store", "Lee Park/Lee.jpg", "Lee Park/Print/Lee.tif"]);
    }

    #[test]
    fn previews_images_only() {
        let mut png = Cursor::new(Vec::new());
        image::RgbImage::new(800, 400).write_to(&mut png, ImageFormat::Png).unwrap();
        assert!(thumbnail(png.get_ref().as_slice()).unwrap().starts_with("data:image/png;base64,"));
        assert!(thumbnail(b"notes".as_slice()).is_err());
    }
}
