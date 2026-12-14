//! Session-only polling. A watch owns no worker or persistent filename list.
//! The publication guard also checks queued work after a watch is stopped.
use crate::queue::{self, SourceStamp};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    path::{Component, Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard, OnceLock},
};
use tauri::async_runtime::spawn_blocking;
type Result<T> = std::result::Result<T, String>;

fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn link(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    meta.is_symlink()
}

fn regular(path: &Path) -> Result<SourceStamp> {
    let meta = path.symlink_metadata().map_err(error)?;
    if !meta.is_file() || link(&meta) {
        return Err("Expected a regular file.".into());
    }
    let (stamp, links) = queue::stamp_with_links(path)?;
    if links != 1 {
        return Err("Hard links are not watched.".into());
    }
    Ok(stamp)
}

#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Folder {
    path: PathBuf,
    resolved: PathBuf,
    // Identities catch a new directory at the same path and volume aliases.
    ancestors: Vec<String>,
}

impl Folder {
    fn read(path: &Path) -> Result<Self> {
        if !path.is_absolute() || path.components().any(|c| matches!(c, Component::ParentDir)) {
            return Err("Choose absolute local folders without '..'.".into());
        }
        #[cfg(windows)]
        {
            use std::path::Prefix;
            if !matches!(path.components().next(), Some(Component::Prefix(p))
                if matches!(p.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
            {
                return Err("Choose folders on a local drive.".into());
            }
        }
        let mut ancestors = Vec::new();
        for dir in path.ancestors() {
            let meta = dir
                .symlink_metadata()
                .map_err(|e| format!("Unavailable folder {}. {e}", dir.display()))?;
            if !meta.is_dir() || link(&meta) {
                return Err(format!(
                    "Choose a folder without links or redirection. {}",
                    dir.display()
                ));
            }
            let mut options = File::options();
            options.read(true);
            #[cfg(windows)]
            {
                use std::os::windows::fs::OpenOptionsExt;
                use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_BACKUP_SEMANTICS;
                options
                    .access_mode(0)
                    .custom_flags(FILE_FLAG_BACKUP_SEMANTICS);
            }
            ancestors.push(
                queue::identity(&options.open(dir).map_err(error)?)
                    .map_err(error)?
                    .0,
            );
        }
        Ok(Self {
            path: path.into(),
            resolved: path.canonicalize().map_err(error)?,
            ancestors,
        })
    }

    fn overlaps(&self, other: &Self) -> bool {
        self.resolved.starts_with(&other.resolved)
            || other.resolved.starts_with(&self.resolved)
            || self.ancestors.contains(&other.ancestors[0])
            || other.ancestors.contains(&self.ancestors[0])
    }
}

#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Trees {
    input: Folder,
    outputs: Vec<Folder>,
}

impl Trees {
    pub(crate) fn resolve(input: &Path, outputs: &[PathBuf]) -> Result<Self> {
        let input = Folder::read(input)?;
        let outputs = outputs
            .iter()
            .map(|p| Folder::read(p))
            .collect::<Result<Vec<_>>>()?;
        if outputs.is_empty() || outputs.iter().any(|out| input.overlaps(out)) {
            return Err("Choose separate watch and destination folders without overlap.".into());
        }
        Ok(Self { input, outputs })
    }

    fn check(&self) -> Result<()> {
        for folder in std::iter::once(&self.input).chain(&self.outputs) {
            if Folder::read(&folder.path)? != *folder {
                return Err(format!(
                    "Watch folder changed. Preview again. {}",
                    folder.path.display()
                ));
            }
        }
        Ok(())
    }

    fn compatible(&self, other: &Self) -> Result<()> {
        for folder in std::iter::once(&self.input).chain(&self.outputs) {
            if folder.overlaps(&other.input) || other.outputs.iter().any(|o| folder.overlaps(o)) {
                return Err("These folders overlap another active watch.".into());
            }
        }
        Ok(())
    }

    // Serialize activation and publication. A paused or edited watch may
    // still have queued jobs, so validate their own approved trees as well.
    pub(crate) fn guard(
        &self,
        source: &Path,
        folder: &Path,
    ) -> Result<MutexGuard<'static, Registry>> {
        let current = registry().lock().unwrap();
        self.check()?;
        if source.parent() != Some(&self.input.path)
            || !self.outputs.iter().any(|o| o.path == folder)
        {
            return Err("Watch paths changed. Preview again.".into());
        }
        regular(source)?;
        for entry in current.values() {
            if entry.trees != *self {
                entry.trees.check()?;
                self.compatible(&entry.trees)?;
            }
        }
        Ok(current)
    }
}

#[derive(Serialize)]
pub(crate) struct Arrival {
    stamp: SourceStamp,
    replacement: bool,
}

#[derive(Default)]
struct Seen {
    last: Option<SourceStamp>,
    stable: bool,
    consumed: bool,
}

struct Scan {
    trees: Trees,
    types: Vec<String>,
    names: HashMap<String, Seen>,
}

impl Scan {
    fn baseline(trees: Trees, types: Vec<String>) -> Result<Self> {
        if types.is_empty() || types.iter().any(|t| !crate::workflow::supported(t)) {
            return Err("Choose supported image, SVG, audio or video extensions.".into());
        }
        let mut scan = Self {
            trees,
            types,
            names: HashMap::new(),
        };
        scan.poll()?;
        for seen in scan.names.values_mut() {
            seen.stable = true;
            seen.consumed = true;
        }
        Ok(scan)
    }

    fn poll(&mut self) -> Result<Vec<Arrival>> {
        self.trees.check()?;
        let mut events = Vec::new();
        let mut present = HashSet::new();
        for item in fs::read_dir(&self.trees.input.path).map_err(error)? {
            let path = item.map_err(error)?.path();
            let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            let key = name.to_lowercase();
            if key.starts_with(['.', '~'])
                || key.ends_with('~')
                || !self
                    .types
                    .iter()
                    .any(|ext| key.rsplit_once('.').is_some_and(|(_, e)| e == ext))
                || !present.insert(key.clone())
            {
                continue;
            }
            let seen = self.names.entry(key).or_default();
            let Ok(stamp) = regular(&path) else {
                // Retry an in-progress copy when the writer releases its lock.
                // Links and directories are never emitted.
                if path
                    .symlink_metadata()
                    .is_ok_and(|m| link(&m) || !m.is_file())
                {
                    seen.consumed = true;
                }
                continue;
            };
            if seen.last.as_ref() != Some(&stamp) {
                seen.last = Some(stamp);
                seen.stable = false;
            } else if !seen.stable {
                events.push(Arrival {
                    stamp,
                    replacement: seen.consumed,
                });
                seen.stable = true;
                seen.consumed = true;
            }
        }
        for (name, seen) in &mut self.names {
            if !present.contains(name) {
                seen.last = None;
                seen.consumed = true;
            }
        }
        Ok(events)
    }
}

pub(crate) struct Entry {
    session: String,
    trees: Trees,
    scan: Arc<Mutex<Scan>>,
}
type Registry = HashMap<String, Entry>;
fn registry() -> &'static Mutex<Registry> {
    static ACTIVE: OnceLock<Mutex<Registry>> = OnceLock::new();
    ACTIVE.get_or_init(Default::default)
}

#[derive(Serialize)]
pub(crate) struct Preview {
    trees: Trees,
    count: usize,
}

#[tauri::command]
pub(crate) async fn watch_prepare(
    id: String,
    session: Option<String>,
    input: PathBuf,
    outputs: Vec<PathBuf>,
    types: Vec<String>,
    approved: Option<Trees>,
) -> Result<Preview> {
    spawn_blocking(move || {
        let trees = Trees::resolve(&input, &outputs)?;
        if session.is_some() && approved.as_ref() != Some(&trees) {
            return Err("Watch folders changed. Preview again.".into());
        }
        register(id, session, trees, types, || registry().lock().unwrap())
    })
    .await
    .map_err(error)?
}

fn register<'a>(
    id: String,
    session: Option<String>,
    trees: Trees,
    types: Vec<String>,
    lock: impl FnOnce() -> MutexGuard<'a, Registry>,
) -> Result<Preview> {
    // A queued job from a stopped watch may still publish here. Hold
    // its publication lock across both the final baseline and insertion.
    let mut current = lock();
    let scan = Scan::baseline(trees.clone(), types)?;
    let count = scan.names.len();
    trees.check()?;
    for (other, entry) in current.iter() {
        if other != &id {
            entry.trees.check()?;
            trees.compatible(&entry.trees)?;
        }
    }
    if let Some(session) = session {
        current.insert(
            id,
            Entry {
                session,
                trees: trees.clone(),
                scan: Arc::new(Mutex::new(scan)),
            },
        );
    }
    Ok(Preview { trees, count })
}

#[tauri::command]
pub(crate) async fn watch_poll(id: String, session: String) -> Result<Vec<Arrival>> {
    spawn_blocking(move || {
        let scan = registry()
            .lock()
            .unwrap()
            .get(&id)
            .filter(|e| e.session == session)
            .ok_or("Watch stopped.")?
            .scan
            .clone();
        let result = scan.lock().unwrap().poll();
        result
    })
    .await
    .map_err(error)?
}

#[tauri::command]
pub(crate) async fn watch_stop(id: String, session: String) {
    let _ = spawn_blocking(move || {
        let mut current = registry().lock().unwrap();
        if current.get(&id).is_some_and(|e| e.session == session) {
            current.remove(&id);
        }
    })
    .await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn folder(base: &Path, name: &str) -> PathBuf {
        let dir = base.join(name);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn watch_includes_output_published_immediately_before_activation() {
        let root = tempdir().unwrap();
        let input = folder(root.path(), "in");
        let output = folder(root.path(), "out");
        let trees = Trees::resolve(&input, &[output]).unwrap();
        let active = Mutex::new(Registry::new());
        let preview = register(
            "new".into(),
            Some("session".into()),
            trees,
            vec!["png".into()],
            || {
                // A queued job from a stopped watch finishes just before the
                // activating watch acquires the publication lock.
                let file = tempfile::NamedTempFile::new_in(&input).unwrap();
                crate::exports::publish(file, &input.join("previous.png")).unwrap();
                active.lock().unwrap()
            },
        )
        .unwrap();
        assert_eq!(preview.count, 1);
        let active = active.lock().unwrap();
        let mut scan = active["new"].scan.lock().unwrap();
        assert!(scan.poll().unwrap().is_empty());
        assert!(scan.poll().unwrap().is_empty());
    }

    #[test]
    fn watch_baseline_stability_replacements_and_resume() {
        let root = tempdir().unwrap();
        let input = folder(root.path(), "in");
        let output = folder(root.path(), "out");
        let baseline = input.join("old.png");
        fs::write(&baseline, b"old").unwrap();
        let trees = Trees::resolve(&input, &[output]).unwrap();
        let mut scan = Scan::baseline(trees.clone(), vec!["png".into()]).unwrap();
        fs::write(input.join("fresh.png.part"), b"data").unwrap();
        fs::write(input.join(".temp.png"), b"hidden").unwrap();
        fs::write(folder(&input, "child.png").join("nested.png"), b"nested").unwrap();
        fs::hard_link(&baseline, input.join("alias.png")).unwrap();
        assert!(scan.poll().unwrap().is_empty());
        fs::remove_file(input.join("alias.png")).unwrap();
        let fresh = input.join("fresh.png");
        fs::rename(input.join("fresh.png.part"), &fresh).unwrap();
        assert!(scan.poll().unwrap().is_empty());
        fs::write(&fresh, b"more data").unwrap();
        assert!(scan.poll().unwrap().is_empty());
        let events = scan.poll().unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].stamp.path, fresh.to_str().unwrap());
        assert!(!events[0].replacement);
        assert!(scan.poll().unwrap().is_empty());
        fs::write(&baseline, b"overwrite").unwrap();
        let mut tmp = tempfile::NamedTempFile::new_in(&input).unwrap();
        std::io::Write::write_all(&mut tmp, b"more data").unwrap();
        tmp.persist(&fresh).unwrap();
        assert!(scan.poll().unwrap().is_empty());
        let events = scan.poll().unwrap();
        assert_eq!(events.len(), 2);
        assert!(events.iter().all(|e| e.replacement));
        assert!(scan.poll().unwrap().is_empty());
        fs::write(input.join("paused.png"), b"paused").unwrap();
        let mut scan = Scan::baseline(trees, vec!["png".into()]).unwrap();
        for _ in 0..3 {
            assert!(scan.poll().unwrap().is_empty());
        }
    }

    #[test]
    fn watch_checks_both_directions_and_replaced_roots_through_publish() {
        let root = tempdir().unwrap();
        let input = folder(root.path(), "in");
        let output = folder(root.path(), "out");
        let other = folder(root.path(), "other");
        assert!(Trees::resolve(&input, &[folder(&input, "child")]).is_err());
        assert!(Trees::resolve(&input, &[root.path().to_owned()]).is_err());
        let approved = Trees::resolve(&input, &[output.clone()]).unwrap();
        assert!(approved
            .compatible(&Trees::resolve(&other, &[input.clone()]).unwrap())
            .is_err());
        assert!(approved
            .compatible(&Trees::resolve(&folder(&output, "nested"), &[other]).unwrap())
            .is_err());
        assert!(approved
            .compatible(&Trees::resolve(&input, &[output.clone()]).unwrap())
            .is_err());
        let source = input.join("fresh.png");
        fs::write(&source, b"fresh").unwrap();
        assert!(approved.guard(&source, &output).is_ok());
        fs::rename(&output, root.path().join("moved")).unwrap();
        fs::create_dir(&output).unwrap();
        assert!(approved.guard(&source, &output).is_err());
        fs::remove_dir(&output).unwrap();
        #[cfg(windows)]
        assert!(std::process::Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .arg(&output)
            .arg(&input)
            .output()
            .unwrap()
            .status
            .success());
        #[cfg(unix)]
        std::os::unix::fs::symlink(&input, &output).unwrap();
        assert!(Trees::resolve(&output, &[root.path().join("moved")]).is_err());
        assert!(approved.guard(&source, &output).is_err());
    }
}
