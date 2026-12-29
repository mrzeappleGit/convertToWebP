use crate::{exports::publish, find_ffmpeg, jobs::Job, probe_video, VideoProbe};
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
    pub(crate) duration: f64,
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) has_audio: bool,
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

pub(crate) fn inspect(exe: &Path, path: &str) -> Result<MediaInfo, String> {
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

pub(crate) fn capture(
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

fn validate_range(start: f64, end: f64, duration: f64) -> Result<(), String> {
    validate_time(start, duration)?;
    validate_time(end, duration)?;
    if end <= start {
        return Err("End time must be after start time.".into());
    }
    Ok(())
}

#[derive(Clone, Copy)]
struct GifOptions {
    start: f64,
    end: f64,
    width: u32,
    fps: u32,
    colors: u32,
}

impl GifOptions {
    fn dimensions(self, info: &MediaInfo) -> Result<(u32, u32), String> {
        validate_range(self.start, self.end, info.duration)?;
        let height = (self.width as f64 * info.height as f64 / info.width as f64).round() as u32;
        if !(1..=4096).contains(&self.width) || !(1..=4096).contains(&height) {
            return Err("Each GIF dimension must be between 1 and 4096 pixels.".into());
        }
        if !(1..=50).contains(&self.fps) || !(4..=256).contains(&self.colors) {
            return Err("Choose 1–50 fps and 4–256 colors.".into());
        }
        // Bound both encoding work and memory needed to play the finished GIF.
        let frames = ((self.end - self.start) * self.fps as f64).round().max(1.) as u32;
        if frames > 6000 || self.width as u64 * height as u64 * frames as u64 > 64_000_000 {
            return Err("Keep the GIF within 6,000 frames and 64 million total pixels.".into());
        }
        Ok((height, frames))
    }
}

pub(crate) fn stage(target: &Path) -> Result<NamedTempFile, String> {
    NamedTempFile::new_in(target.parent().ok_or("Choose a destination.")?)
        .map_err(|e| e.to_string())
}

/// Encode to a private file with an explicit muxer (-f). The caller owns
/// validation and publication. Never share a child handle between jobs.
pub(crate) fn encode_job(
    cmd: &mut Command,
    output: &NamedTempFile,
    task: &crate::jobs::Job,
    seconds: f64,
) -> Result<(), String> {
    use std::{
        io::{BufRead, BufReader, Read},
        process::Stdio,
        thread,
    };

    task.check_sources()?;
    let mut child = cmd
        .args(["-progress", "pipe:1", "-nostats", "-v", "error", "-y"])
        .arg(output.path())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to run FFmpeg: {e}"))?;
    let stdout = child.stdout.take().unwrap();
    let mut stderr = child.stderr.take().unwrap();
    let mut errors = Vec::new();
    let status = thread::scope(|scope| {
        // Drain both pipes even after a cancel. An encoder may stall without
        // writing progress, so the owning thread polls independently.
        scope.spawn(|| {
            let _ = (&mut stderr).take(8192).read_to_end(&mut errors);
            let _ = std::io::copy(&mut stderr, &mut std::io::sink());
        });
        scope.spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if let Some(us) = line
                    .strip_prefix("out_time_us=")
                    .and_then(|t| t.parse::<f64>().ok())
                {
                    if seconds > 0. && !task.cancelled() {
                        task.progress((us / 1e6 / seconds).min(0.99));
                    }
                }
            }
        });
        task.wait_child(&mut child)
    })?;
    task.check()?;
    if !status.success()
        || output
            .as_file()
            .metadata()
            .map_err(|e| e.to_string())?
            .len()
            == 0
    {
        let mut reason = diagnostic(&errors);
        if reason.is_empty() {
            // A crashed FFmpeg prints nothing.
            reason = status.to_string();
        }
        return Err(format!("Could not encode media. {reason}"));
    }
    Ok(())
}

fn palette_pass(cmd: &mut Command, task: &Job) -> Result<std::process::Output, String> {
    use std::io::Read;
    use std::process::Stdio;
    task.check_sources()?;
    let mut child = cmd
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    let mut out = child.stdout.take().unwrap();
    let mut err = child.stderr.take().unwrap();
    let mut stdout = Vec::new();
    let mut stderr = Vec::new();
    let status = std::thread::scope(|scope| {
        scope.spawn(|| {
            let _ = out.read_to_end(&mut stdout);
        });
        scope.spawn(|| {
            let _ = (&mut err).take(8192).read_to_end(&mut stderr);
            let _ = std::io::copy(&mut err, &mut std::io::sink());
        });
        task.wait_child(&mut child)
    })?;
    task.check()?;
    Ok(std::process::Output {
        status,
        stdout,
        stderr,
    })
}

fn write_gif(
    exe: &Path,
    path: &str,
    options: GifOptions,
    target: &Path,
    task: &Job,
) -> Result<String, String> {
    task.check_sources()?;
    let (height, frames) = options.dimensions(&inspect(exe, path)?)?;
    let GifOptions {
        start,
        width,
        fps,
        colors,
        ..
    } = options;
    // Keep frames from the preceding keyframe. Accurate input seeking would
    // discard the last visible frame if only audio remains at the selection.
    let input = |seek: f64| {
        let mut cmd = ffmpeg_command(exe);
        cmd.args([
            "-v",
            "error",
            "-xerror",
            "-noaccurate_seek",
            "-ss",
            &format!("{seek:.6}"),
            "-i",
            path,
        ]);
        cmd
    };
    // Collapse pre-roll to time zero so fps chooses its latest frame. Give
    // fps a positive end timestamp even when all video precedes the range,
    // then extend the sampled result only as far as the requested frame count.
    let mut palette = stage(target)?;
    let mut back = 0.0_f64;
    let (mut cmd, filter) = loop {
        let seek = start - back;
        let filter = format!(
            "setpts=max(PTS-{back:.6}/TB\\,0),tpad=stop_mode=clone:stop=1,\
         fps={fps}:start_time=0:round=up,\
         tpad=stop_mode=clone:stop={frames},trim=end_frame={frames},\
         scale={width}:{height}:flags=lanczos,setsar=1"
        );
        // Two passes avoid queuing the entire clip while palettegen analyses it.
        // Only a single 16x16 palette crosses stdout.
        let result = palette_pass(
            input(seek).args([
                "-map",
                "0:V:0",
                "-vf",
                &format!("{filter},palettegen=max_colors={colors}"),
                "-frames:v",
                "1",
                "-c:v",
                "png",
                "-f",
                "image2pipe",
                "pipe:1",
            ]),
            task,
        )?;
        if !result.status.success() {
            return Err(format!(
                "Could not generate GIF palette. {}",
                diagnostic(&result.stderr)
            ));
        }
        if !result.stdout.is_empty() {
            palette
                .write_all(&result.stdout)
                .map_err(|e| e.to_string())?;
            break (input(seek), filter);
        }
        // Some demuxers seek into the audio-only tail even with noaccurate_seek.
        if seek == 0. {
            return Err("No decodable video frame in this clip.".into());
        }
        back = (back * 2.).max(1.).min(start);
    };
    let file = stage(target)?;
    encode_job(
        cmd.args(["-protocol_whitelist", "file", "-i"])
            .arg(palette.path())
            .args([
                "-filter_complex",
                &format!("[0:V:0]{filter}[frames];[frames][1:v]paletteuse[out]"),
                "-map",
                "[out]",
                "-an",
                "-loop",
                "0",
                "-f",
                "gif",
            ]),
        &file,
        task,
        options.end - start,
    )?;
    task.publish(file, target)
}

fn write_audio(
    exe: &Path,
    path: &str,
    format: &str,
    bitrate: u32,
    target: &Path,
    task: &Job,
) -> Result<String, String> {
    let file = stage_audio(exe, path, format, bitrate, target, task)?;
    task.publish(file, target)
}

pub(crate) fn stage_audio(
    exe: &Path,
    path: &str,
    format: &str,
    bitrate: u32,
    target: &Path,
    task: &Job,
) -> Result<NamedTempFile, String> {
    task.check_sources()?;
    let info = inspect(exe, path)?;
    if !info.has_audio {
        return Err("This video has no audio track.".into());
    }
    let mut cmd = ffmpeg_command(exe);
    cmd.args(["-v", "error", "-xerror", "-i", path, "-map", "0:a:0", "-vn"]);
    match format {
        "mp3" if matches!(bitrate, 96 | 128 | 160 | 192 | 256 | 320) => {
            cmd.args(["-c:a", "libmp3lame", "-b:a", &format!("{bitrate}k")])
        }
        "wav" => cmd.args(["-c:a", "pcm_s16le"]),
        "flac" => cmd.args(["-c:a", "flac"]),
        _ => return Err("Choose WAV, FLAC or a supported MP3 bitrate.".into()),
    };
    let file = stage(target)?;
    encode_job(
        cmd.args(["-abort_on", "empty_output", "-f", format]),
        &file,
        task,
        info.duration,
    )?;
    Ok(file)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn export_gif(
    app: tauri::AppHandle,
    path: String,
    start: f64,
    end: f64,
    width: u32,
    fps: u32,
    colors: u32,
    target: String,
    job: String,
) -> Result<String, String> {
    let task = Job::start(&app, job)?;
    tauri::async_runtime::spawn_blocking(move || {
        write_gif(
            &find_ffmpeg(&app)?,
            &path,
            GifOptions {
                start,
                end,
                width,
                fps,
                colors,
            },
            Path::new(&target),
            &task,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn gif_preview(path: String) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        use std::io::Read;
        let mut file = std::fs::File::open(path).map_err(|e| e.to_string())?;
        let mut bytes = vec![0; 6];
        file.read_exact(&mut bytes).map_err(|e| e.to_string())?;
        if bytes != b"GIF89a" && bytes != b"GIF87a" {
            return Err("Could not preview the saved GIF.".into());
        }
        const LIMIT: usize = 128 * 1024 * 1024;
        file.take((LIMIT + 1 - bytes.len()) as u64)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        if bytes.len() > LIMIT {
            return Err("The saved GIF exceeds the 128 MiB preview limit.".into());
        }
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn extract_audio(
    app: tauri::AppHandle,
    path: String,
    format: String,
    bitrate: u32,
    target: String,
    job: String,
) -> Result<String, String> {
    let task = Job::start(&app, job)?;
    tauri::async_runtime::spawn_blocking(move || {
        write_audio(
            &find_ffmpeg(&app)?,
            &path,
            &format,
            bitrate,
            Path::new(&target),
            &task,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn integration_ffmpeg() -> Option<&'static Path> {
        let bundled = if cfg!(windows) {
            concat!(env!("CARGO_MANIFEST_DIR"), "/../resources/ffmpeg.exe")
        } else {
            concat!(env!("CARGO_MANIFEST_DIR"), "/../resources/ffmpeg")
        };
        for exe in [Path::new("ffmpeg"), Path::new(bundled)] {
            if ffmpeg_command(exe)
                .arg("-version")
                .output()
                .is_ok_and(|result| result.status.success())
            {
                eprintln!("Running integration test with {}", exe.display());
                return Some(exe);
            }
        }
        // Successful tests hide captured stderr, so CI must fail on missing coverage.
        let message = "FFmpeg integration tests require ffmpeg on PATH or in resources/.";
        assert!(std::env::var_os("CI").is_none(), "{message}");
        eprintln!("Skipping test. {message}");
        None
    }

    #[test]
    fn gif_limits() {
        assert!(validate_range(3.0, 2.0, 5.0).is_err());
        assert!(validate_range(0., 2., 2.).is_ok());
        for (start, end) in [(0., 0.), (-1., 0.1), (1., 2.01), (0., f64::NAN)] {
            assert!(validate_range(start, end, 2.).is_err());
        }
        let info = MediaInfo {
            duration: 2.,
            width: 270,
            height: 480,
            has_audio: true,
        };
        let options = GifOptions {
            start: 0.,
            end: 2.,
            width: 270,
            fps: 12,
            colors: 256,
        };
        assert_eq!(options.dimensions(&info).unwrap(), (480, 24));
        for invalid in [
            GifOptions {
                width: 0,
                ..options
            },
            GifOptions {
                width: 4000,
                ..options
            },
            GifOptions {
                colors: 257,
                ..options
            },
            GifOptions { fps: 0, ..options },
        ] {
            assert!(invalid.dimensions(&info).is_err());
        }
    }

    #[test]
    fn gif_holds_last_video_frame_when_audio_continues() {
        use image::AnimationDecoder;
        let Some(exe) = integration_ffmpeg() else {
            return;
        };
        let dir = tempfile::tempdir().unwrap();
        let input = dir.path().join("mismatch.mp4");
        let path = input.to_str().unwrap();
        assert!(ffmpeg_command(exe)
            .args([
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=s=160x90:r=2:d=2"
            ])
            .args(["-f", "lavfi", "-i", "sine=d=8", "-c:v", "mpeg4", path])
            .status()
            .unwrap()
            .success());
        let save = |start, end| {
            let options = GifOptions {
                start,
                end,
                width: 160,
                fps: 12,
                colors: 256,
            };
            let file = write_gif(
                exe,
                path,
                options,
                &dir.path().join("hold.gif"),
                &Job::test("gif-hold"),
            )
            .unwrap();
            let bytes = std::fs::read(file).unwrap();
            let gif = image::codecs::gif::GifDecoder::new(std::io::Cursor::new(bytes)).unwrap();
            gif.into_frames().collect_frames().unwrap()
        };
        let reference = save(1.5, 2.);
        let held = save(6., 7.);
        assert_eq!(held.len(), 12);
        assert!(held
            .iter()
            .all(|frame| frame.buffer() == reference[0].buffer()));
    }

    #[test]
    fn looping_gifs_and_full_first_audio_track() {
        use image::AnimationDecoder;
        let Some(exe) = integration_ffmpeg() else {
            return;
        };
        let dir = tempfile::tempdir().unwrap();
        let input = dir.path().join("portrait.mp4");
        let path = input.to_str().unwrap();
        assert!(ffmpeg_command(exe)
            .args([
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=s=270x480:r=24:d=2",
                "-f",
                "lavfi",
                "-i",
                "sine=d=2",
                "-f",
                "lavfi",
                "-i",
                "sine=d=0.4",
                "-map",
                "0:v",
                "-map",
                "1:a",
                "-map",
                "2:a",
                "-c:v",
                "mpeg4",
                path
            ])
            .status()
            .unwrap()
            .success());
        let options = GifOptions {
            start: 0.,
            end: 2.,
            width: 270,
            fps: 12,
            colors: 256,
        };
        let target = dir.path().join("loop.gif");
        std::fs::write(&target, b"keep").unwrap();
        let save = |opts, id| write_gif(exe, path, opts, &target, &Job::test(id)).unwrap();
        let (full, short) = std::thread::scope(|s| {
            let first = s.spawn(|| save(options, "gif-full"));
            let second = save(
                GifOptions {
                    start: 1.99,
                    colors: 32,
                    ..options
                },
                "gif-short",
            );
            (first.join().unwrap(), second)
        });
        assert_ne!(full, short);
        assert_eq!(std::fs::read(&target).unwrap(), b"keep");
        for (file, count) in [(full, 24), (short, 1)] {
            let bytes = std::fs::read(file).unwrap();
            assert!(bytes
                .windows(16)
                .any(|w| w == b"NETSCAPE2.0\x03\x01\x00\x00\x00"));
            let gif = image::codecs::gif::GifDecoder::new(std::io::Cursor::new(bytes)).unwrap();
            let frames = gif.into_frames().collect_frames().unwrap();
            assert_eq!(frames.len(), count);
            assert_eq!(frames[0].buffer().dimensions(), (270, 480));
            if count == 24 {
                let duration: u32 = frames
                    .iter()
                    .map(|frame| {
                        let (n, d) = frame.delay().numer_denom_ms();
                        n / d
                    })
                    .sum();
                assert!(duration.abs_diff(2000) <= 20);
            } else {
                let palette: std::collections::HashSet<_> =
                    frames[0].buffer().pixels().map(|p| p.0).collect();
                assert!(palette.len() <= 32);
            }
        }
        for format in ["mp3", "wav", "flac"] {
            let target = dir.path().join(format!("track.{format}"));
            let audio =
                write_audio(exe, path, format, 192, &target, &Job::test("audio-extract")).unwrap();
            let decoded = ffmpeg_command(exe)
                .args([
                    "-v", "error", "-i", &audio, "-ac", "1", "-ar", "8000", "-f", "s16le", "pipe:1",
                ])
                .output()
                .unwrap();
            assert!(decoded.status.success());
            assert!((decoded.stdout.len() as f64 / 16000. - 2.).abs() < 0.1);
        }
    }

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
        let Some(exe) = integration_ffmpeg() else {
            return;
        };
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
        assert!(write_audio(
            exe,
            path,
            "wav",
            192,
            &dir.path().join("silent.wav"),
            &Job::test("audio-silent")
        )
        .unwrap_err()
        .contains("no audio"));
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
