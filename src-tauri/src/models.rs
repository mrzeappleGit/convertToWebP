use crate::jobs::Job;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::Duration,
};
use tauri::{async_runtime::spawn_blocking, AppHandle};
use tempfile::NamedTempFile;

#[derive(Deserialize, Serialize, Clone)]
struct Model {
    id: String,
    name: String,
    purpose: String,
    source: String,
    url: String,
    license: String,
    file: String,
    bytes: u64,
    sha256: String,
}

#[derive(Serialize)]
pub(crate) struct ModelStatus {
    #[serde(flatten)]
    model: Model,
    installed: bool,
    corrupt: bool,
}

fn manifest(id: &str) -> Result<Model, String> {
    serde_json::from_str::<Vec<Model>>(include_str!("models.json"))
        .expect("embedded model manifest")
        .into_iter()
        .find(|m| m.id == id)
        .ok_or_else(|| "Unknown model".into())
}

fn storage() -> PathBuf {
    crate::settings_path().join("models")
}

fn error(err: impl std::fmt::Display) -> String {
    err.to_string()
}

// Only app-owned names inside a real directory. Reject symlinks, device
// paths, junctions and non-regular files before opening or deleting anything.
fn metadata(path: &Path, directory: bool) -> Result<Option<fs::Metadata>, String> {
    if !path.is_absolute() {
        return Err("Choose an absolute local path".into());
    }
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        if !matches!(path.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
        {
            return Err("Choose a local drive".into());
        }
    }
    let meta = match fs::symlink_metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        other => other.map_err(error)?,
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Err("Linked paths are not supported".into());
        }
    }
    if !(if directory {
        meta.is_dir()
    } else {
        meta.is_file()
    }) {
        return Err("Unexpected file type or link".into());
    }
    Ok(Some(meta))
}

struct Lease(PathBuf);
fn leases() -> &'static Mutex<HashSet<PathBuf>> {
    static IN_USE: OnceLock<Mutex<HashSet<PathBuf>>> = OnceLock::new();
    IN_USE.get_or_init(Default::default)
}

impl Lease {
    fn claim(root: &Path, m: &Model) -> Result<Self, String> {
        metadata(root, true)?;
        let path = root.join(&m.file);
        metadata(&path, false)?;
        if !leases().lock().unwrap().insert(path.clone()) {
            return Err("Model in use. Wait for the current job to finish.".into());
        }
        Ok(Self(path))
    }
}

impl Drop for Lease {
    fn drop(&mut self) {
        leases().lock().unwrap().remove(&self.0);
    }
}

// Hash the exact bytes the runtime consumes, never reopen a path after checking it.
pub(crate) struct VerifiedModel {
    _lease: Lease,
    bytes: Vec<u8>,
}
impl VerifiedModel {
    pub fn bytes(&self) -> &[u8] {
        &self.bytes
    }
}

fn read_verified(path: &Path, m: &Model) -> Result<Option<Vec<u8>>, String> {
    let Some(meta) = metadata(path, false)? else {
        return Ok(None);
    };
    if meta.len() != m.bytes {
        return Ok(None);
    }
    let mut data = Vec::with_capacity(m.bytes as usize);
    File::open(path)
        .map_err(error)?
        .take(m.bytes + 1)
        .read_to_end(&mut data)
        .map_err(error)?;
    Ok(
        (data.len() as u64 == m.bytes && format!("{:x}", Sha256::digest(&data)) == m.sha256)
            .then_some(data),
    )
}

fn verified(root: &Path, m: &Model) -> Result<VerifiedModel, String> {
    let lease = Lease::claim(root, m)?;
    let bytes = read_verified(&lease.0, m)?
        .ok_or_else(|| format!("Install or repair {} in Menu → Optional models.", m.name))?;
    Ok(VerifiedModel {
        _lease: lease,
        bytes,
    })
}

#[cfg(test)]
pub(crate) fn test_speech(root: &Path) -> Result<VerifiedModel, String> {
    whisper_rs::install_logging_hooks();
    verified(root, &manifest("speech")?)
}

#[cfg(test)]
pub(crate) fn test_background(root: &Path) -> Result<VerifiedModel, String> {
    verified(root, &manifest("background")?)
}

pub(crate) fn acquire(id: &str) -> Result<VerifiedModel, String> {
    let model = verified(&storage(), &manifest(id)?)?;
    if id == "speech" {
        // Suppress whisper.cpp diagnostics (including decoded tokens) even in debug builds.
        whisper_rs::install_logging_hooks();
    }
    Ok(model)
}

fn status(root: &Path, model: Model) -> Result<ModelStatus, String> {
    metadata(root, true)?;
    let path = root.join(&model.file);
    let installed = read_verified(&path, &model)?.is_some();
    let corrupt = !installed && metadata(&path, false)?.is_some();
    Ok(ModelStatus {
        model,
        installed,
        corrupt,
    })
}

fn remove(root: &Path, m: &Model) -> Result<(), String> {
    let lease = Lease::claim(root, m)?;
    if metadata(&lease.0, false)?.is_some() {
        fs::remove_file(&lease.0).map_err(error)?;
    }
    Ok(())
}

struct Stage<'a> {
    target: Lease,
    file: NamedTempFile,
    hash: Sha256,
    len: u64,
    progress: u64,
    model: &'a Model,
    job: &'a Job,
}

impl<'a> Stage<'a> {
    fn new(root: &Path, model: &'a Model, job: &'a Job) -> Result<Self, String> {
        job.check()?;
        let target = Lease::claim(root, model)?;
        let mut builder = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.recursive(true).create(root).map_err(error)?;
        metadata(root, true)?;
        let file = NamedTempFile::new_in(root).map_err(error)?;
        Ok(Self {
            target,
            file,
            hash: Sha256::new(),
            len: 0,
            progress: 0,
            model,
            job,
        })
    }

    fn write(&mut self, bytes: &[u8]) -> Result<(), String> {
        self.job.check()?;
        self.len += bytes.len() as u64;
        if self.len > self.model.bytes {
            return Err("Model exceeds the expected size".into());
        }
        self.file.write_all(bytes).map_err(error)?;
        self.hash.update(bytes);
        let percent = self.len * 99 / self.model.bytes;
        if percent > self.progress {
            self.progress = percent;
            self.job.progress(percent as f64 / 100.);
        }
        Ok(())
    }

    fn finish(self) -> Result<(), String> {
        if self.len != self.model.bytes {
            return Err("Incomplete model file".into());
        }
        if format!("{:x}", self.hash.finalize()) != self.model.sha256 {
            return Err("Model SHA-256 mismatch".into());
        }
        self.file.as_file().sync_all().map_err(error)?;
        metadata(&self.target.0, false)?;
        self.job.check()?;
        self.file.persist(&self.target.0).map_err(error)?;
        self.job.progress(1.);
        Ok(())
    }
}

fn import(root: &Path, m: &Model, source: &Path, job: &Job) -> Result<(), String> {
    if metadata(source, false)?.map(|meta| meta.len()) != Some(m.bytes) {
        return Err(format!("Expected {} ({} bytes)", m.file, m.bytes));
    }
    let mut input = File::open(source).map_err(error)?;
    let mut stage = Stage::new(root, m, job)?;
    let mut buf = vec![0; 65536];
    loop {
        let n = input.read(&mut buf).map_err(error)?;
        if n == 0 {
            return stage.finish();
        }
        stage.write(&buf[..n])?;
    }
}

async fn download(root: &Path, m: &Model, job: &Job) -> Result<(), String> {
    let mut stage = Stage::new(root, m, job)?;
    let client = reqwest::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(60))
        .user_agent("CipherLoom")
        .build()
        .map_err(error)?;
    tokio::select! {
        _ = job.wait_cancelled() => Err("Canceled".into()),
        result = async {
            let mut response = client.get(&m.url).send().await
                .and_then(reqwest::Response::error_for_status)
                .map_err(|e| e.without_url().to_string())?;
            if response.content_length().is_some_and(|n| n != m.bytes) {
                return Err("Unexpected download size".into());
            }
            while let Some(chunk) = response.chunk().await.map_err(|e| e.without_url().to_string())? {
                stage.write(&chunk)?;
            }
            stage.finish()
        } => result,
    }
}

#[tauri::command]
pub(crate) async fn model_status(id: String) -> Result<ModelStatus, String> {
    spawn_blocking(move || status(&storage(), manifest(&id)?))
        .await
        .map_err(error)?
}

#[tauri::command]
pub(crate) async fn remove_model(id: String) -> Result<(), String> {
    spawn_blocking(move || remove(&storage(), &manifest(&id)?))
        .await
        .map_err(error)?
}

#[tauri::command]
pub(crate) async fn install_model(
    app: AppHandle,
    id: String,
    local_path: Option<String>,
    job: String,
) -> Result<ModelStatus, String> {
    let task = Job::start(&app, job)?;
    let model = manifest(&id)?;
    if let Some(path) = local_path {
        let m = model.clone();
        spawn_blocking(move || import(&storage(), &m, Path::new(&path), &task))
            .await
            .map_err(error)??;
    } else {
        download(&storage(), &model, &task).await?;
    }
    Ok(ModelStatus {
        model,
        installed: true,
        corrupt: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    #[ignore = "Set CIPHERLOOM_CHECK_DOWNLOADS=1 to fetch and verify both public sources in a tempdir"]
    fn check_model_downloads() {
        if std::env::var("CIPHERLOOM_CHECK_DOWNLOADS").as_deref() != Ok("1") {
            return;
        }
        let root = tempdir().unwrap();
        let job = Job::test("source-check");
        for id in ["background", "speech"] {
            let model = manifest(id).unwrap();
            tauri::async_runtime::block_on(download(root.path(), &model, &job)).unwrap();
            assert!(status(root.path(), model).unwrap().installed);
        }
    }

    #[test]
    #[ignore = "Requires CIPHERLOOM_FIXTURES with samples/{speech.wav,art.png}, weights/ and FFmpeg"]
    fn offline_cpu_fixtures() {
        use rten_tensor::{prelude::*, NdTensor};
        use whisper_rs::{FullParams, SamplingStrategy, WhisperContext};
        let base = PathBuf::from(std::env::var_os("CIPHERLOOM_FIXTURES").unwrap());
        let root = tempdir().unwrap();
        let job = Job::test("offline-fixtures");
        let load = |id| {
            let m = manifest(id).unwrap();
            import(root.path(), &m, &base.join("weights").join(&m.file), &job).unwrap();
            verified(root.path(), &m).unwrap()
        };
        let speech = load("speech");
        whisper_rs::install_logging_hooks();
        let ctx = WhisperContext::new_from_buffer_with_params(speech.bytes(), Default::default())
            .unwrap();
        let mut state = ctx.create_state().unwrap();
        let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
        params.set_language(None);
        let pcm = std::process::Command::new("ffmpeg")
            .args(["-v", "error", "-i"])
            .arg(base.join("samples/speech.wav"))
            .args(["-ac", "1", "-ar", "16000", "-f", "f32le", "-"])
            .output()
            .unwrap();
        assert!(pcm.status.success());
        let samples: Vec<_> = pcm
            .stdout
            .chunks_exact(4)
            .map(|b| f32::from_le_bytes(b.try_into().unwrap()))
            .collect();
        state.full(params, &samples).unwrap();
        let mut timed = false;
        for line in state.as_iter() {
            println!(
                "{} to {} cs: {line}",
                line.start_timestamp(),
                line.end_timestamp()
            );
            timed |= !line.to_string().trim().is_empty()
                && line.end_timestamp() > line.start_timestamp();
        }
        assert!(timed);
        let cutout = load("background");
        let net = rten::Model::load(cutout.bytes().to_vec()).unwrap();
        let rgb = image::open(base.join("samples/art.png"))
            .unwrap()
            .resize_exact(320, 320, image::imageops::FilterType::Triangle)
            .to_rgb8();
        let input = NdTensor::from_fn([1, 3, 320, 320], |[_, c, y, x]| {
            (rgb.get_pixel(x as u32, y as u32)[c] as f32 / 255. - [0.485, 0.456, 0.406][c])
                / [0.229, 0.224, 0.225][c]
        });
        let mask = net
            .run_one(input.into(), None)
            .unwrap()
            .into_tensor::<f32>()
            .unwrap();
        assert_eq!(mask.len(), 320 * 320);
        let (lo, hi) = mask
            .iter()
            .fold((1f32, 0f32), |(lo, hi), &v| (lo.min(v), hi.max(v)));
        println!("Mask range {lo}..{hi}");
        assert!(hi - lo > 0.05);
    }

    fn fixture() -> Model {
        let mut m = manifest("background").unwrap();
        m.bytes = 3;
        m.sha256 = format!("{:x}", Sha256::digest(b"abc"));
        m
    }

    #[test]
    fn offline_import_verify_remove_and_reject_untrusted_paths() {
        let dir = tempdir().unwrap();
        let root = dir.path().join("models");
        let source = dir.path().join("offline");
        fs::write(&source, b"abc").unwrap();
        let m = fixture();
        let job = Job::test("offline");
        assert!(manifest("../unknown").is_err());
        assert!(import(&root, &m, Path::new("relative"), &job).is_err());
        assert!(import(&root, &m, dir.path(), &job).is_err());
        assert!(!status(&root, m.clone()).unwrap().installed);
        import(&root, &m, &source, &job).unwrap();
        let guard = verified(&root, &m).unwrap();
        assert_eq!(guard.bytes(), b"abc");
        assert!(remove(&root, &m).is_err());
        assert!(import(&root, &m, &source, &job).is_err());
        drop(guard);
        let target = root.join(&m.file);
        fs::write(&target, b"bad").unwrap();
        assert!(status(&root, m.clone()).unwrap().corrupt);
        assert!(verified(&root, &m).is_err());
        import(&root, &m, &source, &job).unwrap();
        assert!(status(&root, m.clone()).unwrap().installed);
        fs::write(root.join("unrelated"), b"keep").unwrap();
        remove(&root, &m).unwrap();
        assert!(!target.exists());
        assert!(source.exists());
        assert!(root.join("unrelated").exists());
    }

    #[test]
    fn interrupted_oversize_wrong_hash_and_cancel_preserve_working_install() {
        let root = tempdir().unwrap();
        let m = fixture();
        let target = root.path().join(&m.file);
        fs::write(&target, b"abc").unwrap();
        let original_hash = Sha256::digest(fs::read(&target).unwrap());
        let job = Job::test("interrupt");
        // A stream can also fail before finalization, or while waiting for the next bytes.
        let mut partial = Stage::new(root.path(), &m, &job).unwrap();
        partial.write(b"a").unwrap();
        drop(partial);
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
        for data in [&b"ab"[..], b"abcd", b"def", b"abc"] {
            let mut stage = Stage::new(root.path(), &m, &job).unwrap();
            if data == b"abc" {
                stage.write(data).unwrap();
                crate::jobs::cancel_job("interrupt".into()).unwrap();
                assert!(stage.finish().is_err());
            } else {
                assert!(stage.write(data).and_then(|_| stage.finish()).is_err());
            }
            let hash_after_failed_install = Sha256::digest(fs::read(&target).unwrap());
            assert_eq!(hash_after_failed_install, original_hash);
            assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
        }
    }
}
