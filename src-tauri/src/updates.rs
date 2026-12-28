use super::{
    rename_noreplace, verify_update_signature, CURRENT_VERSION, GITHUB_REPO, UPDATE_PUBKEY,
};
use futures_util::StreamExt;
use serde::Serialize;
use std::{
    ffi::OsStr,
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    process::Command,
    sync::{Mutex, OnceLock},
    time::Duration,
};
use tauri::Emitter;
use tokio::sync::oneshot;

/// The release asset this build installs. CI publishes it with a `.sig` beside it.
const ASSET: &str = if cfg!(windows) {
    "CipherLoom.exe"
} else if cfg!(target_os = "macos") {
    "CipherLoom-macos-arm64.app.tar.gz"
} else {
    "CipherLoom-linux-x64.AppImage"
};

/// Passed to the new version with the name of the copy it replaced.
const UPDATED_FROM: &str = "--updated-from";

static ORIGINAL: OnceLock<Option<String>> = OnceLock::new();

fn identity(path: &Path) -> Option<String> {
    let file = fs::File::open(path).ok()?;
    crate::queue::identity(&file).ok().map(|(id, _)| id)
}

/// Call at startup, while the path this app was opened from still leads to it.
pub fn remember_location() {
    ORIGINAL.get_or_init(|| identity(&location()?));
}

/// What an update replaces. None for a copy that can't replace itself, or one
/// that was moved while running, as something else may have taken its place.
fn installed() -> Option<PathBuf> {
    let path = location()?;
    let original = ORIGINAL.get()?.as_deref()?;
    (identity(&path)? == original).then_some(path)
}

/// The exe, the whole .app, or the AppImage file. None for a deb or rpm install.
fn location() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    if cfg!(windows) {
        Some(exe)
    } else if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        app_bundle(&exe)
    } else if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
        app_image(&exe, std::env::var_os("APPIMAGE")?.into(), std::env::var_os("APPDIR")?.into())
    } else {
        None
    }
}

/// CipherLoom.app, given CipherLoom.app/Contents/MacOS/app.
fn app_bundle(exe: &Path) -> Option<PathBuf> {
    let bundle = exe.ancestors().nth(3)?;
    (bundle.extension()? == "app" && exe.parent()?.ends_with("Contents/MacOS"))
        .then(|| bundle.to_owned())
}

/// Programs started from another AppImage inherit its variables, so only trust
/// them when this executable runs from inside the mounted image.
fn app_image(exe: &Path, image: PathBuf, mount: PathBuf) -> Option<PathBuf> {
    exe.starts_with(mount).then_some(image)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    available: bool,
    current_version: String,
    latest_version: String,
    download_bytes: Option<u64>,
    download_url: String,
    release_url: String,
    release_notes: String,
}

fn version(tag: &str) -> Option<[u32; 3]> {
    let tag = tag.strip_prefix(['v', 'V']).unwrap_or(tag);
    let mut numbers = tag.split('.');
    let mut result = [0; 3];
    for part in &mut result {
        let digits = numbers.next()?;
        if !digits.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        *part = digits.parse().ok()?;
    }
    numbers.next().is_none().then_some(result)
}

fn download_url(tag: &str) -> String {
    format!("https://github.com/{GITHUB_REPO}/releases/download/{tag}/{ASSET}")
}

fn valid_download(url: &str) -> bool {
    let Some(tag) = url.rsplit('/').nth(1) else {
        return false;
    };
    version(tag).is_some_and(|v| v > version(CURRENT_VERSION).unwrap()) && download_url(tag) == url
}

fn release_info(release: &serde_json::Value, replaceable: bool) -> Result<UpdateInfo, String> {
    let tag = release["tag_name"].as_str().unwrap_or("");
    let latest = version(tag)
        .ok_or("The release has an invalid version number. Check the releases page.")?;
    let available = latest > version(CURRENT_VERSION).unwrap();
    let url = download_url(tag);
    let assets = release["assets"].as_array().into_iter().flatten();
    let asset = |name: &str, href: &str| {
        assets
            .clone()
            .find(|item| item["name"] == name && item["browser_download_url"] == href)
    };
    let binary = asset(ASSET, &url);
    let signed = binary.is_some() && asset(&format!("{ASSET}.sig"), &format!("{url}.sig")).is_some();
    let automatic = available && replaceable && !UPDATE_PUBKEY.is_empty() && signed;
    Ok(UpdateInfo {
        available,
        current_version: CURRENT_VERSION.to_owned(),
        latest_version: tag.to_owned(),
        download_bytes: binary.and_then(|item| item["size"].as_u64()),
        download_url: if automatic { url } else { String::new() },
        release_url: format!("https://github.com/{GITHUB_REPO}/releases/tag/{tag}"),
        release_notes: release["body"].as_str().unwrap_or_default().to_owned(),
    })
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(format!("CipherLoom/{CURRENT_VERSION}"))
        .connect_timeout(Duration::from_secs(10))
        .read_timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn check_for_updates() -> Result<UpdateInfo, String> {
    let resp = client()?
        .get(format!(
            "https://api.github.com/repos/{GITHUB_REPO}/releases/latest"
        ))
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                "The update check timed out. Try again.".to_owned()
            } else {
                "Could not reach GitHub. Check your connection and retry.".to_owned()
            }
        })?;
    match resp.status().as_u16() {
        403 | 429 => {
            return Err(
                "GitHub limited update checks. Try again later or open the releases page.".into(),
            )
        }
        404 => return Err("No published release was found.".into()),
        200 => (),
        _ => {
            return Err(format!(
                "GitHub returned {}. Try again later.",
                resp.status()
            ))
        }
    }
    let release = resp
        .json()
        .await
        .map_err(|_| "GitHub returned unreadable release information.")?;
    release_info(&release, installed().is_some())
}

#[derive(Default)]
pub struct DownloadState {
    lock: tokio::sync::Mutex<()>,
    cancel: Mutex<Option<oneshot::Sender<()>>>,
}

#[tauri::command]
pub fn cancel_update_download(state: tauri::State<'_, DownloadState>) -> Result<(), String> {
    let mut active = state.cancel.lock().unwrap();
    let cancel = active.take().ok_or("The download has already finished.")?;
    cancel
        .send(())
        .map_err(|_| "The download has already finished.".to_owned())
}

#[derive(Clone, Serialize)]
struct Progress {
    stage: &'static str,
    downloaded: u64,
    total: Option<u64>,
}

async fn download(
    app: &tauri::AppHandle,
    url: &str,
    dir: &Path,
) -> Result<tempfile::TempPath, String> {
    let client = client()?;
    let signature = client
        .get(format!("{url}.sig"))
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| format!("Signature download failed: {e}"))?
        .text()
        .await
        .map_err(|e| format!("Cannot read signature: {e}"))?;
    let response = client
        .get(url)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| format!("Download failed: {e}"))?;
    let total = response.content_length().filter(|size| *size > 0);
    let mut file = tempfile::Builder::new().prefix(".cipherloom-").suffix(".part").tempfile_in(dir)
        .map_err(|e| format!("Cannot write to the application folder. {} {e}", if cfg!(target_os = "macos") {
            "Move CipherLoom to your Applications folder and open it from there, or use the release page."
        } else {
            "Download manually from the release page."
        }))?;
    let mut downloaded = 0;
    let mut last = None;
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("Download interrupted: {e}"))?;
        file.write_all(&chunk)
            .map_err(|e| format!("Cannot save update: {e}"))?;
        downloaded += chunk.len() as u64;
        let step = total.map_or(downloaded / 524288, |size| downloaded * 100 / size);
        if last != Some(step) {
            last = Some(step);
            app.emit(
                "update-progress",
                Progress {
                    stage: "download",
                    downloaded,
                    total,
                },
            )
            .ok();
        }
    }
    if downloaded == 0 || total.is_some_and(|size| size != downloaded) {
        return Err("Incomplete download. Please retry.".into());
    }
    file.as_file()
        .sync_all()
        .map_err(|e| format!("Cannot save update: {e}"))?;
    app.emit(
        "update-progress",
        Progress {
            stage: "verify",
            downloaded,
            total,
        },
    )
    .ok();
    let data = fs::read(file.path()).map_err(|e| format!("Cannot read download: {e}"))?;
    verify_update_signature(&data, &signature, UPDATE_PUBKEY)?;
    Ok(file.into_temp_path())
}

// Windows can briefly hold a sharing lock on a newly launched image.
fn move_image(source: &Path, destination: &Path) -> io::Result<()> {
    for _ in 0..20 {
        match rename_noreplace(source, destination) {
            Err(error) if cfg!(windows) && error.raw_os_error() == Some(32) => {
                std::thread::sleep(Duration::from_millis(100))
            }
            other => return other,
        }
    }
    rename_noreplace(source, destination)
}

fn remove(path: &Path) -> io::Result<()> {
    if path.is_dir() {
        fs::remove_dir_all(path)
    } else {
        fs::remove_file(path)
    }
}

// A running app can be renamed on every platform. Move the old one aside for
// recovery and never overwrite an existing backup or start a shell.
fn replace_and_launch(
    current: &Path,
    install: impl FnOnce(&Path) -> io::Result<()>,
    launch: impl FnOnce(&Path, &OsStr) -> io::Result<()>,
) -> Result<(), String> {
    let mut name = current.file_name().ok_or("Cannot locate CipherLoom")?.to_owned();
    name.push(format!(".{CURRENT_VERSION}.{}.bak", std::process::id()));
    let backup = current.with_file_name(&name);
    move_image(current, &backup)
        .map_err(|e| format!("Cannot back up CipherLoom. Check folder permissions. {e}"))?;
    let failed = match install(current) {
        Err(error) => error,
        Ok(()) => match launch(current, &name) {
            Ok(()) => return Ok(()),
            Err(error) => {
                remove(current).map_err(|e| {
                    format!(
                        "Restart failed. Previous app saved at {}. {e}",
                        backup.display()
                    )
                })?;
                error
            }
        },
    };
    move_image(&backup, current)
        .map_err(|e| format!("Restore the previous app from {}. {e}", backup.display()))?;
    Err(format!(
        "Update failed. Your previous version was restored. {failed}"
    ))
}

/// Deletes the copy that an update of `current` moved aside, and nothing with any other name.
fn remove_backup(current: &Path, backup: &str) -> Option<()> {
    let (tag, pid) = backup
        .strip_prefix(current.file_name()?.to_str()?)?
        .strip_prefix('.')?
        .strip_suffix(".bak")?
        .rsplit_once('.')?;
    version(tag)?;
    pid.parse::<u32>().ok()?;
    remove(&current.with_file_name(backup)).ok()
}

/// Called once the window has loaded, which shows that this version works.
/// Windows keeps its backups.
pub fn started() {
    if cfg!(windows) {
        return;
    }
    let mut args = std::env::args_os().skip_while(|arg| arg != UPDATED_FROM).skip(1);
    if let Some(backup) = args.next() {
        std::thread::spawn(move || remove_backup(&installed()?, backup.to_str()?));
    }
}

fn run(command: &mut Command) -> io::Result<()> {
    let output = command.output()?;
    if output.status.success() {
        return Ok(());
    }
    Err(io::Error::other(String::from_utf8_lossy(&output.stderr).into_owned()))
}

fn install_update(current: &Path, staged: tempfile::TempPath) -> Result<(), String> {
    if cfg!(target_os = "macos") {
        let dir = current.parent().ok_or("Cannot locate app folder")?;
        let unpacked = tempfile::Builder::new()
            .prefix(".cipherloom-")
            .tempdir_in(dir)
            .map_err(|e| format!("Cannot unpack the update. {e}"))?;
        run(Command::new("/usr/bin/tar").arg("-xzf").arg(&staged).arg("-C").arg(unpacked.path()))
            .map_err(|e| format!("Cannot unpack the update. {e}"))?;
        let update = unpacked.path().join("CipherLoom.app");
        // `open` can report success for a broken app, so check it before replacing anything.
        run(Command::new("/usr/bin/codesign").args(["--verify", "--deep", "--strict"]).arg(&update))
            .map_err(|e| format!("The update is damaged and was not installed. {e}"))?;
        return replace_and_launch(
            current,
            |app| rename_noreplace(&update, app),
            // -n starts the new copy while this one is still closing.
            |app, backup| {
                run(Command::new("/usr/bin/open").arg("-n").arg(app)
                    .arg("--args").arg(UPDATED_FROM).arg(backup))
            },
        );
    }
    if cfg!(target_os = "linux") {
        // Downloads aren't executable. Take the mode of the AppImage being replaced.
        fs::metadata(current)
            .and_then(|info| fs::set_permissions(&staged, info.permissions()))
            .map_err(|e| format!("Cannot prepare the update. {e}"))?;
    }
    replace_and_launch(
        current,
        |app| staged.persist_noclobber(app).map_err(|e| e.error),
        |app, backup| {
            let mut command = Command::new(app);
            command.arg(UPDATED_FROM).arg(backup);
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                command.creation_flags(0x08000000); // CREATE_NO_WINDOW
            }
            command.spawn().map(|_| ())
        },
    )
}

#[tauri::command]
pub async fn download_and_install_update(
    app: tauri::AppHandle,
    state: tauri::State<'_, DownloadState>,
    url: String,
) -> Result<(), String> {
    let current = installed()
        .filter(|_| !UPDATE_PUBKEY.is_empty() && valid_download(&url))
        .ok_or("Use the releases page to install this version manually.")?;
    let dir = current.parent().ok_or("Cannot locate app folder")?;
    let _lock = state
        .lock
        .try_lock()
        .map_err(|_| "An update is already running.")?;
    let (cancel, mut canceled) = oneshot::channel();
    *state.cancel.lock().unwrap() = Some(cancel);
    let result = tokio::select! {
        biased;
        _ = &mut canceled => return Err("Download canceled.".into()),
        result = download(&app, &url, dir) => result,
    };
    if state.cancel.lock().unwrap().take().is_none() {
        return Err("Download canceled.".into());
    }
    let staged = result?;
    // A download takes long enough for something else to be put in its place.
    if installed().as_ref() != Some(&current) {
        return Err("CipherLoom was moved during the download, so nothing was changed. Open it again and retry.".into());
    }
    app.emit(
        "update-progress",
        Progress {
            stage: "restart",
            downloaded: 0,
            total: None,
        },
    )
    .ok();
    install_update(&current, staged)?;
    app.exit(0);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn persist(staged: tempfile::TempPath) -> impl FnOnce(&Path) -> io::Result<()> {
        move |to| staged.persist_noclobber(to).map_err(|e| e.error)
    }

    // Run a disposable copy of this test binary so we exercise Windows image
    // locking without touching the installed app or starting any shell.
    #[cfg(windows)]
    #[test]
    fn updates_replace_a_running_windows_image() {
        use std::os::windows::process::CommandExt;
        if let Ok(folder) = std::env::var("CIPHERLOOM_UPDATE_TEST_DIR") {
            let dir = Path::new(&folder);
            fs::write(dir.join("started"), b"ready").unwrap();
            for _ in 0..300 {
                if dir.join("done").exists() {
                    return;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            panic!("Replacement timed out");
        }
        let folder = tempfile::tempdir().unwrap();
        let dir = folder.path();
        let running = dir.join("App & test.exe");
        let binary = std::env::current_exe().unwrap();
        fs::copy(&binary, &running).unwrap();
        let staged = tempfile::NamedTempFile::new_in(dir)
            .unwrap()
            .into_temp_path();
        fs::copy(binary, &staged).unwrap();
        let mut child = Command::new(&running)
            .args([
                "--exact",
                "updates::tests::updates_replace_a_running_windows_image",
            ])
            .env("CIPHERLOOM_UPDATE_TEST_DIR", dir)
            .creation_flags(0x08000000)
            .spawn()
            .unwrap();
        for _ in 0..200 {
            if dir.join("started").exists() {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(dir.join("started").exists());
        let result = replace_and_launch(&running, persist(staged), |exe, _| {
            let status = Command::new(exe)
                .args([
                    "--exact",
                    "updates::tests::updates_only_accept_newer_stable_cipherloom_releases",
                ])
                .creation_flags(0x08000000)
                .status()?;
            assert!(status.success());
            Ok(())
        });
        fs::write(dir.join("done"), b"done").unwrap();
        assert!(child.wait().unwrap().success());
        result.unwrap();
    }

    #[test]
    fn updates_only_accept_newer_stable_cipherloom_releases() {
        assert_eq!(version("v2.10.0"), Some([2, 10, 0]));
        for tag in [
            "",
            "v3.0",
            "v3.0.0-beta.1",
            "3.bad.4",
            "v2.0.1.0",
            "v3/0.1.2",
        ] {
            assert!(version(tag).is_none());
        }
        assert!(!valid_download(&download_url(CURRENT_VERSION)));
        assert!(!valid_download(&download_url("v1.0.0")));
        let url = download_url("v999.0.0");
        assert!(valid_download(&url));
        assert!(!valid_download(&url.replace("github.com", "example.com")));
        assert!(!valid_download(&format!("{url}?other")));
    }

    #[test]
    fn updates_require_the_exact_asset_and_signature() {
        let url = download_url("v999.0.0");
        let mut data = json!({"tag_name":"v999.0.0", "body":"Notes", "assets":[
            {"name":ASSET, "browser_download_url":url, "size":1000},
            {"name":format!("{ASSET}.sig"), "browser_download_url":format!("{url}.sig")}
        ]});
        let info = release_info(&data, true).unwrap();
        assert!(info.available);
        assert_eq!(info.download_bytes, Some(1000));
        assert_eq!(info.download_url, url);
        assert_eq!(info.release_notes, "Notes");
        assert!(release_info(&data, false).unwrap().download_url.is_empty());
        data["assets"][1]["browser_download_url"] = json!("wrong");
        assert!(release_info(&data, true).unwrap().download_url.is_empty());
        data["assets"] = json!([]);
        assert!(release_info(&data, true).unwrap().download_url.is_empty());
        data["tag_name"] = json!(CURRENT_VERSION);
        assert!(!release_info(&data, true).unwrap().available);
    }

    #[test]
    fn updates_restore_on_launch_failure_and_retain_backup_on_success() {
        let dir = tempfile::tempdir().unwrap();
        let current = dir.path().join("My App & 100%.exe");
        fs::write(&current, b"original").unwrap();
        for fail in [true, false] {
            let stage = tempfile::NamedTempFile::new_in(dir.path())
                .unwrap()
                .into_temp_path();
            fs::write(&stage, b"new").unwrap();
            let result = replace_and_launch(&current, persist(stage), |exe, _| {
                assert_eq!(fs::read(exe).unwrap(), b"new");
                if fail {
                    Err(io::Error::other("test"))
                } else {
                    Ok(())
                }
            });
            assert_eq!(fail, result.is_err());
            if fail {
                assert_eq!(fs::read(&current).unwrap(), b"original");
            }
        }
        assert_eq!(fs::read(&current).unwrap(), b"new");
        let names = || {
            let entries = fs::read_dir(dir.path()).unwrap().flatten();
            entries.map(|e| e.file_name().into_string().unwrap()).collect::<Vec<_>>()
        };
        let backup = names().into_iter().find(|name| name.ends_with(".bak")).unwrap();
        assert_eq!(fs::read(dir.path().join(&backup)).unwrap(), b"original");

        // Only the exact copy the update made can be cleared.
        for name in ["My App & 100%.exe", "My App & 100%.exe.bak", "My App & 100%.exe.3.1.0.x.bak", "../Other.exe.3.1.0.1.bak"] {
            assert!(remove_backup(&current, name).is_none(), "{name}");
        }
        assert_eq!(names().len(), 2);
        remove_backup(&current, &backup).unwrap();
        assert_eq!(names(), ["My App & 100%.exe"]);
    }

    #[test]
    fn updates_notice_another_file_in_the_old_place() {
        let dir = tempfile::tempdir().unwrap();
        let (path, moved) = (dir.path().join("C.AppImage"), dir.path().join("moved"));
        fs::write(&path, b"running").unwrap();
        let original = identity(&path);
        assert!(original.is_some());
        fs::rename(&path, &moved).unwrap();
        fs::write(&path, b"unrelated").unwrap();
        assert_ne!(identity(&path), original);
        assert_eq!(identity(&moved), original);
    }

    #[test]
    fn updates_replace_only_a_mac_bundle_or_the_running_appimage() {
        let bundle = |exe: &str| app_bundle(Path::new(exe));
        assert_eq!(
            bundle("/Applications/CipherLoom.app/Contents/MacOS/app"),
            Some("/Applications/CipherLoom.app".into())
        );
        assert_eq!(bundle("/src/target/debug/app"), None);
        assert_eq!(bundle("/work/project.app/target/debug/app"), None);
        let image = |exe: &str| app_image(Path::new(exe), "/home/me/C.AppImage".into(), "/tmp/.mount_C1".into());
        assert_eq!(image("/tmp/.mount_C1/usr/bin/app"), Some("/home/me/C.AppImage".into()));
        assert_eq!(image("/usr/bin/app"), None);
    }

    /// Updates a disposable app whose program is a script, and waits for the new one to start.
    #[cfg(unix)]
    #[test]
    fn updates_install_and_open_a_mac_app_or_appimage() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let started = dir.path().join("started");
        let script = format!("#!/bin/sh\nprintf '%s ' \"$@\" > '{0}.part'\nmv '{0}.part' '{0}'\n", started.display());
        let program = |path: &Path, text: &str| {
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
            fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
        };
        let staged = tempfile::NamedTempFile::new_in(dir.path()).unwrap().into_temp_path();
        let current = if cfg!(target_os = "macos") {
            let bundle = |root: &Path, text: &str| {
                program(&root.join("Contents/MacOS/app"), text);
                fs::write(root.join("Contents/Info.plist"), concat!(
                    "<?xml version=\"1.0\"?><plist version=\"1.0\"><dict>",
                    "<key>CFBundleExecutable</key><string>app</string>",
                    "<key>CFBundleIdentifier</key><string>com.cipherloom.update-test</string>",
                    "<key>CFBundlePackageType</key><string>APPL</string></dict></plist>"
                )).unwrap();
            };
            let build = tempfile::tempdir().unwrap();
            let update = build.path().join("CipherLoom.app");
            let pack = |to: &Path| run(Command::new("/usr/bin/tar").arg("-czf").arg(to)
                .arg("-C").arg(build.path()).arg("CipherLoom.app")).unwrap();
            // A renamed app keeps its name.
            let current = dir.path().join("My Loom.app");
            bundle(&current, "#!/bin/sh\n");
            // An unsigned or damaged app must leave the installed one alone.
            bundle(&update, &script);
            let damaged = tempfile::NamedTempFile::new_in(dir.path()).unwrap().into_temp_path();
            pack(&damaged);
            assert!(install_update(&current, damaged).unwrap_err().contains("damaged"));
            assert_eq!(fs::read(current.join("Contents/MacOS/app")).unwrap(), b"#!/bin/sh\n");
            run(Command::new("/usr/bin/codesign").args(["--sign", "-"]).arg(&update)).unwrap();
            pack(&staged);
            current
        } else {
            fs::write(&staged, &script).unwrap();
            let current = dir.path().join("CipherLoom_3.1.0.AppImage");
            program(&current, "#!/bin/sh\n");
            current
        };
        install_update(&current, staged).unwrap();
        for _ in 0..200 {
            if started.exists() {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(started.exists(), "The new version did not start");
        // The new version is told which copy to clear.
        let args = fs::read_to_string(&started).unwrap();
        let backup = args.trim_end().strip_prefix(&format!("{UPDATED_FROM} ")).unwrap();
        remove_backup(&current, backup).unwrap();
        let left = fs::read_dir(dir.path()).unwrap().flatten().map(|e| e.path());
        assert!(left.into_iter().all(|path| path == started || path == current));
    }

    /// Set CURRENT to a disposable installed copy and UPDATE to a release file.
    #[ignore = "installs and opens a real release"]
    #[test]
    fn updates_install_a_real_release() {
        let current = PathBuf::from(std::env::var_os("CURRENT").unwrap());
        let staged = tempfile::NamedTempFile::new_in(current.parent().unwrap())
            .unwrap()
            .into_temp_path();
        fs::copy(std::env::var_os("UPDATE").unwrap(), &staged).unwrap();
        install_update(&current, staged).unwrap();
    }
}
