//! A lease spans one queued step, including worker IPC and native child jobs.
//! Only metadata is retained. A missing q- lease always fails closed.
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs::File,
    path::Path,
    sync::{Arc, Mutex, OnceLock},
};
use tempfile::NamedTempFile;

#[derive(Clone, Serialize, Deserialize, PartialEq)]
pub(crate) struct SourceStamp {
    pub(crate) path: String,
    identity: String,
    size: String,
    modified: String,
}

#[cfg(windows)]
pub(crate) fn identity(file: &File) -> std::io::Result<(String, u64)> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
    };
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: the borrowed file remains open and info is writable for this call.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok((
        format!(
            "{}:{}:{}",
            info.dwVolumeSerialNumber, info.nFileIndexHigh, info.nFileIndexLow
        ),
        info.nNumberOfLinks.into(),
    ))
}

#[cfg(unix)]
pub(crate) fn identity(file: &File) -> std::io::Result<(String, u64)> {
    use std::os::unix::fs::MetadataExt;
    let meta = file.metadata()?;
    Ok((format!("{}:{}", meta.dev(), meta.ino()), meta.nlink()))
}

fn stamp(path: &Path) -> Result<SourceStamp, String> {
    stamp_with_links(path).map(|(stamp, _)| stamp)
}

pub(crate) fn stamp_with_links(path: &Path) -> Result<(SourceStamp, u64), String> {
    let changed = || {
        format!(
            "Source changed or unavailable: {}. Start a fresh run.",
            path.display()
        )
    };
    let file = File::open(path).map_err(|_| changed())?;
    let info = file.metadata().map_err(|_| changed())?;
    if !info.is_file() {
        return Err(changed());
    }
    let modified = info
        .modified()
        .map_err(|_| changed())?
        .duration_since(std::time::UNIX_EPOCH);
    let (identity, links) = identity(&file).map_err(|_| changed())?;
    Ok((
        SourceStamp {
            path: path.to_string_lossy().into_owned(),
            identity,
            size: info.len().to_string(),
            modified: match modified {
                Ok(t) => t.as_nanos().to_string(),
                Err(e) => format!("-{}", e.duration().as_nanos()),
            },
        },
        links,
    ))
}

pub(crate) fn verify(sources: &[SourceStamp]) -> Result<(), String> {
    for source in sources {
        if stamp(Path::new(&source.path))? != *source {
            return Err(format!(
                "Source changed: {}. Start a fresh run.",
                source.path
            ));
        }
    }
    Ok(())
}

struct Lease {
    sources: Vec<SourceStamp>,
    canceled: Mutex<bool>,
    workflow: Arc<Mutex<Option<crate::workflow::Stage>>>,
}

// A stage belongs to a single queue attempt. Dropping the lease on queue_end
// cleans up its last private intermediate on success, error or cancellation.
pub(crate) fn workflow(
    job: &str,
    path: &Path,
) -> Result<Arc<Mutex<Option<crate::workflow::Stage>>>, String> {
    let lease = lease(job)?;
    if !lease.sources.iter().any(|s| Path::new(&s.path) == path) {
        return Err("Workflow input wasn't approved.".into());
    }
    Ok(lease.workflow.clone())
}

fn leases() -> &'static Mutex<HashMap<String, Arc<Lease>>> {
    static LEASES: OnceLock<Mutex<HashMap<String, Arc<Lease>>>> = OnceLock::new();
    LEASES.get_or_init(Default::default)
}

fn lease(job: &str) -> Result<Arc<Lease>, String> {
    leases()
        .lock()
        .unwrap()
        .get(job)
        .cloned()
        .ok_or_else(|| "Queue step expired.".into())
}

pub(crate) fn cancel(job: &str) {
    if let Ok(lease) = lease(job) {
        *lease.canceled.lock().unwrap() = true;
    }
}

pub(crate) fn check(job: &str) -> Result<(), String> {
    let lease = lease(job)?;
    if *lease.canceled.lock().unwrap() {
        return Err("Canceled".into());
    }
    verify(&lease.sources)
}

pub(crate) fn publish(job: &str, file: NamedTempFile, target: &Path) -> Result<String, String> {
    let lease = lease(job)?;
    verify(&lease.sources)?;
    // Linearize cancel and publication. A completed output is never rolled back.
    let canceled = lease.canceled.lock().unwrap();
    if *canceled {
        return Err("Canceled".into());
    }
    crate::exports::publish(file, target)
}

fn begin(job: &str, sources: Vec<SourceStamp>) -> Result<(), String> {
    if !job.starts_with("q-") || sources.is_empty() || sources.len() > 500 {
        return Err("Invalid queue step.".into());
    }
    verify(&sources)?;
    let mut active = leases().lock().unwrap();
    if active.contains_key(job) {
        return Err("Queue step already active.".into());
    }
    active.insert(
        job.into(),
        Arc::new(Lease {
            sources,
            canceled: Mutex::new(false),
            workflow: Default::default(),
        }),
    );
    Ok(())
}

#[tauri::command]
pub(crate) async fn queue_sources(
    paths: Vec<String>,
) -> Result<Vec<Result<SourceStamp, String>>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        paths.iter().map(|p| stamp(Path::new(p))).collect()
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn queue_begin(job: String, sources: Vec<SourceStamp>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || begin(&job, sources))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) fn queue_end(job: String) {
    leases().lock().unwrap().remove(&job);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, io::Write};
    use tempfile::tempdir;

    #[test]
    fn queue_image_in_source_folder_never_replaces_original() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("photo.png");
        image::RgbaImage::new(8, 8).save(&path).unwrap();
        let original = fs::read(&path).unwrap();
        let id = "q-image-real";
        begin(id, vec![stamp(&path).unwrap()]).unwrap();
        let task = crate::jobs::Job::test(id);
        let result = crate::convert_batch(
            crate::ConvertImageArgs {
                source_path: path.to_string_lossy().into_owned(),
                dest_path: dir.path().to_string_lossy().into_owned(),
                format: "png".into(),
                quality: 100,
                convert: true,
                compress: false,
                rename: false,
                resize: true,
                resize_percent: 50,
                target_size_bytes: None,
            },
            &task,
            |_, _, _| {},
        )
        .unwrap();
        assert_eq!(fs::read(&path).unwrap(), original);
        assert_eq!(
            result.output_paths[0],
            dir.path().join("photo (2).png").to_string_lossy()
        );
        assert_eq!(
            image::image_dimensions(&result.output_paths[0]).unwrap(),
            (4, 4)
        );
        queue_end(id.into());
    }

    #[test]
    fn queue_legacy_video_and_two_pass_exports_preserve_collisions_and_remove_staging() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("clip.mp4");
        let exe = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../resources")
            .join(if cfg!(windows) {
                "ffmpeg.exe"
            } else {
                "ffmpeg"
            });
        let exe = if exe.is_file() {
            exe.as_path()
        } else {
            Path::new("ffmpeg")
        };
        let generate = crate::media::ffmpeg_command(exe)
            .args([
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=160x120:rate=12:duration=1",
                "-c:v",
                "libx264",
            ])
            .arg(&path)
            .output()
            .unwrap();
        assert!(
            generate.status.success(),
            "{}",
            String::from_utf8_lossy(&generate.stderr)
        );
        let id = "q-real-video";
        begin(id, vec![stamp(&path).unwrap()]).unwrap();
        let task = crate::jobs::Job::test(id);
        for name in ["clip_converted.mp4", "clip_compressed.mp4"] {
            fs::write(dir.path().join(name), b"keep").unwrap();
        }
        let converted = crate::convert_video_file(
            exe,
            crate::VideoConvertArgs {
                source_path: path.to_string_lossy().into_owned(),
                dest_path: String::new(),
                format: "mp4".into(),
                video_codec: "libx264".into(),
                audio_codec: "aac".into(),
                crf: 24,
                resolution: String::new(),
            },
            &task,
        )
        .unwrap();
        let compressed = crate::compress_video_file(
            exe,
            crate::CompressVideoArgs {
                source_path: path.to_string_lossy().into_owned(),
                dest_path: String::new(),
                format: "mp4".into(),
                target_size_bytes: 50 * 1024,
            },
            &task,
        )
        .unwrap();
        for (name, output) in [
            ("converted", converted),
            ("compressed", compressed.output_path),
        ] {
            assert_eq!(
                fs::read(dir.path().join(format!("clip_{name}.mp4"))).unwrap(),
                b"keep"
            );
            assert_eq!(
                output,
                dir.path()
                    .join(format!("clip_{name} (2).mp4"))
                    .to_string_lossy()
            );
            assert!(crate::probe_video(exe, &output).unwrap().duration_secs > 0.);
        }
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 5);
        queue_end(id.into());
    }

    #[test]
    fn queue_replacement_same_size_and_time_invalidates_all_join_inputs() {
        let dir = tempdir().unwrap();
        let paths = ["a", "b"].map(|name| dir.path().join(name));
        for path in &paths {
            fs::write(path, b"abc").unwrap();
        }
        let sources = paths.iter().map(|p| stamp(p).unwrap()).collect::<Vec<_>>();
        let modified = fs::metadata(&paths[1]).unwrap().modified().unwrap();
        let old = dir.path().join("old");
        fs::rename(&paths[1], &old).unwrap();
        fs::write(&paths[1], b"xyz").unwrap();
        fs::File::options()
            .write(true)
            .open(&paths[1])
            .unwrap()
            .set_modified(modified)
            .unwrap();
        assert!(verify(&sources).is_err());
        fs::remove_file(&paths[1]).unwrap();
        assert!(verify(&sources).is_err());
    }

    #[test]
    fn queue_changed_or_canceled_before_publish_discards_stage_and_preserves_others() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("photo.png");
        fs::write(&path, b"original").unwrap();
        let sources = vec![stamp(&path).unwrap()];
        let stage = || {
            let mut f = tempfile::NamedTempFile::new_in(dir.path()).unwrap();
            f.write_all(b"output").unwrap();
            f
        };
        let first = "q-test-queue-first";
        let second = "q-test-queue-second";
        begin(first, sources.clone()).unwrap();
        begin(second, sources.clone()).unwrap();
        let a = crate::jobs::Job::test(first);
        let b = crate::jobs::Job::test(second);
        crate::jobs::cancel_job(first.into()).unwrap();
        assert!(a.publish(stage(), &path).is_err());
        assert_eq!(
            b.publish(stage(), &path).unwrap(),
            dir.path().join("photo (2).png").to_string_lossy()
        );
        assert_eq!(fs::read(&path).unwrap(), b"original");
        fs::write(&path, b"edited").unwrap();
        assert!(b.publish(stage(), &path).is_err());
        assert!(begin("q-test-queue-retry", sources).is_err());
        fs::remove_file(&path).unwrap();
        assert!(b.publish(stage(), &path).is_err());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
        queue_end(first.into());
        queue_end(second.into());
    }
}
