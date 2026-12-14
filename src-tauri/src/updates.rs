use super::{
    rename_noreplace, verify_update_signature, CURRENT_VERSION, GITHUB_REPO, UPDATE_PUBKEY,
};
use futures_util::StreamExt;
use serde::Serialize;
use std::{
    fs,
    io::{self, Write},
    path::Path,
    sync::Mutex,
    time::Duration,
};
use tauri::Emitter;
use tokio::sync::oneshot;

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
    format!("https://github.com/{GITHUB_REPO}/releases/download/{tag}/CipherLoom.exe")
}

fn valid_download(url: &str) -> bool {
    let Some(tag) = url.rsplit('/').nth(1) else {
        return false;
    };
    version(tag).is_some_and(|v| v > version(CURRENT_VERSION).unwrap()) && download_url(tag) == url
}

fn release_info(release: &serde_json::Value, windows: bool) -> Result<UpdateInfo, String> {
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
    let binary = asset("CipherLoom.exe", &url);
    let signed = binary.is_some() && asset("CipherLoom.exe.sig", &format!("{url}.sig")).is_some();
    let automatic = available && windows && !UPDATE_PUBKEY.is_empty() && signed;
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
    release_info(&release, cfg!(windows))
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
        .map_err(|e| format!("Cannot write to the application folder. Download manually from the release page. {e}"))?;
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

// Windows allows a running image to be renamed. Keep the previous binary for
// recovery and never overwrite an existing backup or start a shell.
fn replace_and_launch(
    current: &Path,
    staged: tempfile::TempPath,
    launch: impl FnOnce(&Path) -> io::Result<()>,
) -> Result<(), String> {
    let backup =
        current.with_extension(format!("exe.{CURRENT_VERSION}.{}.bak", std::process::id()));
    move_image(current, &backup)
        .map_err(|e| format!("Cannot back up CipherLoom. Check folder permissions. {e}"))?;
    let install = staged.persist_noclobber(current).map_err(|e| e.error);
    let failed = match install {
        Err(error) => error,
        Ok(()) => match launch(current) {
            Ok(()) => return Ok(()),
            Err(error) => {
                fs::remove_file(current).map_err(|e| {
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

#[tauri::command]
pub async fn download_and_install_update(
    app: tauri::AppHandle,
    state: tauri::State<'_, DownloadState>,
    url: String,
) -> Result<(), String> {
    if !cfg!(windows) || UPDATE_PUBKEY.is_empty() || !valid_download(&url) {
        return Err("Use the releases page to install this version manually.".into());
    }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let dir = exe.parent().ok_or("Cannot locate app folder")?;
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
    app.emit(
        "update-progress",
        Progress {
            stage: "restart",
            downloaded: 0,
            total: None,
        },
    )
    .ok();
    replace_and_launch(&exe, staged, |path| {
        let mut command = std::process::Command::new(path);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }
        command.spawn().map(|_| ())
    })?;
    app.exit(0);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    // Run a disposable copy of this test binary so we exercise Windows image
    // locking without touching the installed app or starting any shell.
    #[cfg(windows)]
    #[test]
    fn updates_replace_a_running_windows_image() {
        use std::os::windows::process::CommandExt;
        use std::process::Command;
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
        let result = replace_and_launch(&running, staged, |exe| {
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
    fn updates_require_the_exact_windows_asset_and_signature() {
        let url = download_url("v999.0.0");
        let mut data = json!({"tag_name":"v999.0.0", "body":"Notes", "assets":[
            {"name":"CipherLoom.exe", "browser_download_url":url, "size":1000},
            {"name":"CipherLoom.exe.sig", "browser_download_url":format!("{url}.sig")}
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
            let result = replace_and_launch(&current, stage, |exe| {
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
        assert!(fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .any(|entry| fs::read(entry.path()).unwrap() == b"original"));
    }
}
