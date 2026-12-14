use crate::{exports::publish, find_ffmpeg, probe_video, VideoProbe};
use base64::{engine::general_purpose::STANDARD, Engine};
use regex::Regex;
use serde::Serialize;
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::{io::Write, path::Path, process::Command};
use tempfile::NamedTempFile;

pub(super) fn ffmpeg_command(exe: &Path) -> Command {
    let mut cmd = Command::new(exe);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    cmd.args([
        "-nostdin",
        "-hide_banner",
        "-protocol_whitelist",
        "file,pipe",
    ]);
    cmd
}

// Match FFmpeg's automatic quarter turns. Convert anamorphic content to square
// pixels for stills and GIFs, keeping the compressor's coded dimensions intact.
pub(super) fn display_size<'a>(
    width: u32,
    height: u32,
    stream: &str,
    metadata: impl Iterator<Item = &'a str>,
) -> (u32, u32) {
    let width = Regex::new(r"SAR (\d+):(\d+)")
        .unwrap()
        .captures(stream)
        .and_then(|caps| {
            let n = caps[1].parse::<u32>().ok()?;
            let d = caps[2].parse::<u32>().ok()?;
            (n > 0 && d > 0).then(|| (width as f64 * n as f64 / d as f64).round() as u32)
        })
        .unwrap_or(width);
    let rotation = Regex::new(r"(?i)(?:rotation of |rotate\s*:\s*)([-+]?\d+(?:\.\d+)?)").unwrap();
    for line in metadata.take_while(|line| !line.trim_start().starts_with("Stream #")) {
        if let Some(angle) = rotation
            .captures(line)
            .and_then(|c| c[1].parse::<f64>().ok())
        {
            if (angle.abs() % 180.0 - 90.).abs() < 1.0 {
                return (height, width);
            }
        }
    }
    (width, height)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaInfo {
    duration: f64,
    width: u32,
    height: u32,
    has_audio: bool,
}

impl From<VideoProbe> for MediaInfo {
    fn from(probe: VideoProbe) -> Self {
        Self {
            duration: probe.duration_secs,
            width: probe.display_width,
            height: probe.display_height,
            has_audio: probe.has_audio,
        }
    }
}

fn inspect(exe: &Path, path: &str) -> Result<MediaInfo, String> {
    if !Path::new(path).is_file() {
        return Err("Choose an existing local video file.".into());
    }
    let info = MediaInfo::from(probe_video(exe, path)?);
    if !info.duration.is_finite() || info.duration <= 0. {
        return Err("Could not determine the video duration.".into());
    }
    if info.width == 0
        || info.height == 0
        || u64::from(info.width) * u64::from(info.height) > 100_000_000
    {
        return Err("Unsupported video dimensions.".into());
    }
    Ok(info)
}

fn validate_time(seconds: f64, duration: f64) -> Result<(), String> {
    if !(0.0..=duration).contains(&seconds) {
        return Err(format!("Choose a time between 0 and {duration} seconds."));
    }
    Ok(())
}

fn diagnostic(stderr: &[u8]) -> String {
    String::from_utf8_lossy(stderr)
        .trim()
        .lines()
        .take(2)
        .collect::<Vec<_>>()
        .join("\n")
        .chars()
        .take(300)
        .collect()
}

fn capture(
    exe: &Path,
    path: &str,
    seconds: f64,
    format: &str,
    preview: bool,
) -> Result<Vec<u8>, String> {
    let codec = match format {
        "png" => "png",
        "jpg" | "jpeg" => "mjpeg",
        _ => return Err("Choose PNG or JPEG.".into()),
    };
    let info = inspect(exe, path)?;
    validate_time(seconds, info.duration)?;
    let ratio = if preview {
        (800.0 / info.width.max(info.height) as f64).min(1.)
    } else {
        1.
    };
    let scale = |size| (size as f64 * ratio).round().max(1.) as u32;
    let filter = format!(
        "scale={}:{},setsar=1",
        scale(info.width),
        scale(info.height)
    );

    // A seek after the last PTS can succeed with zero bytes, especially for
    // low frame rates or a longer audio stream. Retry from earlier and hold
    // the final frame until the target. Only one encoded frame crosses stdout.
    let mut back = 0.0_f64;
    loop {
        let seek = (seconds - back).max(0.);
        let mut cmd = ffmpeg_command(exe);
        cmd.args([
            "-v",
            "error",
            "-ss",
            &format!("{seek:.6}"),
            "-i",
            path,
            "-map",
            "0:V:0",
        ]);
        let filters = if back == 0. {
            filter.clone()
        } else {
            format!(
                "tpad=stop_mode=clone:stop_duration={:.6},trim=start={:.6},{filter}",
                back + 1.,
                seconds - seek
            )
        };
        if codec == "mjpeg" {
            cmd.args(["-pix_fmt", "yuvj444p", "-q:v", "2"]);
        }
        cmd.args([
            "-vf",
            &filters,
            "-frames:v",
            "1",
            "-c:v",
            codec,
            "-f",
            "image2pipe",
            "pipe:1",
        ]);
        let out = cmd
            .output()
            .map_err(|e| format!("Failed to run FFmpeg: {e}"))?;
        if !out.status.success() {
            return Err(format!(
                "Could not capture frame. {}",
                diagnostic(&out.stderr)
            ));
        }
        if !out.stdout.is_empty() {
            return Ok(out.stdout);
        }
        if seek == 0. {
            return Err(format!(
                "No decodable video frame at this time. {}",
                diagnostic(&out.stderr)
            ));
        }
        back = (back * 2.).max(1.).min(seconds);
    }
}

fn write_frame(
    exe: &Path,
    path: &str,
    seconds: f64,
    format: &str,
    target: &Path,
) -> Result<String, String> {
    let bytes = capture(exe, path, seconds, format, false)?;
    let mut file = NamedTempFile::new_in(target.parent().ok_or("Choose a destination.")?)
        .map_err(|e| e.to_string())?;
    file.write_all(&bytes).map_err(|e| e.to_string())?;
    publish(file, target)
}

#[tauri::command]
pub async fn media_info(app: tauri::AppHandle, path: String) -> Result<MediaInfo, String> {
    tauri::async_runtime::spawn_blocking(move || inspect(&find_ffmpeg(&app)?, &path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn preview_frame(
    app: tauri::AppHandle,
    path: String,
    seconds: f64,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = capture(&find_ffmpeg(&app)?, &path, seconds, "png", true)?;
        Ok(format!("data:image/png;base64,{}", STANDARD.encode(bytes)))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn save_frame(
    app: tauri::AppHandle,
    path: String,
    seconds: f64,
    format: String,
    target: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        write_frame(
            &find_ffmpeg(&app)?,
            &path,
            seconds,
            &format,
            Path::new(&target),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn damaged_video_diagnostics_fit_in_the_panel() {
        let log = "Decoder missing\nInvalid packet\n".repeat(500);
        assert_eq!(
            diagnostic(log.as_bytes()),
            "Decoder missing\nInvalid packet"
        );
        assert!(diagnostic("é".repeat(800).as_bytes()).chars().count() <= 300);
    }

    #[test]
    fn timestamp_must_be_in_bounds() {
        for time in [-1., f64::NAN, f64::INFINITY, 2.001] {
            assert!(validate_time(time, 2.).is_err());
        }
        assert!(validate_time(0., 2.).is_ok());
        assert!(validate_time(2., 2.).is_ok());
    }

    #[test]
    fn missing_tools_and_missing_input_are_reported() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("clip.mp4");
        assert!(inspect(Path::new("ffmpeg"), path.to_str().unwrap()).is_err());
        std::fs::write(&path, b"dummy").unwrap();
        assert!(
            inspect(&dir.path().join("missing.exe"), path.to_str().unwrap())
                .unwrap_err()
                .contains("FFmpeg")
        );
    }

    #[test]
    fn quarter_turn_changes_display_dimensions() {
        let probe = crate::parse_probe_output("Duration: 00:01:00.00\n Stream #0:0: Video: h264, 1920x1080\n  Side data:\n   Display Matrix: rotation of -90.00 degrees\n Stream #0:1: Audio: aac").unwrap();
        let info = MediaInfo::from(probe);
        assert_eq!((info.width, info.height), (1080, 1920));
        assert!(info.has_audio);
    }

    #[test]
    fn portrait_frames_and_bounded_preview_at_end_of_low_fps_clip() {
        let exe = Path::new("ffmpeg");
        if ffmpeg_command(exe).arg("-version").output().is_err() {
            eprintln!("Skipping FFmpeg integration test. Install ffmpeg on PATH.");
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let input = dir.path().join("portrait.mkv");
        let path = input.to_str().unwrap();
        assert!(ffmpeg_command(exe)
            .args(["-v", "error"])
            .args([
                "-f",
                "lavfi",
                "-i",
                "testsrc2=s=360x900:r=2:d=2",
                "-c:v",
                "ffv1",
                path
            ])
            .status()
            .unwrap()
            .success());
        let info = inspect(exe, path).unwrap();
        assert!(!info.has_audio);
        let preview = capture(exe, path, 1.999, "png", true).unwrap();
        let image = image::load_from_memory(&preview).unwrap();
        assert!(image.height() <= 800 && image.width() * 5 == image.height() * 2);
        assert_eq!(preview, capture(exe, path, 1.5, "png", true).unwrap());
        for format in ["jpg", "png"] {
            let target = dir.path().join(format!("saved.{format}"));
            std::fs::write(&target, b"keep").unwrap();
            let saved = write_frame(exe, path, 2., format, &target).unwrap();
            assert_eq!(image::image_dimensions(saved).unwrap(), (360, 900));
            assert_eq!(std::fs::read(&target).unwrap(), b"keep");
        }
    }
}
