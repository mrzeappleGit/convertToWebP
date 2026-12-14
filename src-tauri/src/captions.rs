use crate::{exports::read_bytes, find_ffmpeg, jobs::Job, media, models, parse_hms};
use serde::{Deserialize, Serialize};
use std::{
    io::{BufRead, BufReader, Read, Write},
    path::Path,
    process::{Child, Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::Duration,
};
use tauri::{async_runtime::spawn_blocking, AppHandle};
use tempfile::NamedTempFile;
use whisper_rs::{FullParams, SamplingStrategy, WhisperContext};

type Result<T> = std::result::Result<T, String>;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[derive(Debug, Deserialize, Serialize)]
pub(crate) struct Cue {
    start: u64,
    end: u64,
    text: String,
}

#[derive(Serialize)]
pub(crate) struct Source {
    duration: f64,
    video: bool,
    render: bool,
}
impl Source {
    fn ms(&self) -> u64 {
        (self.duration * 1000.).round() as u64
    }
}

fn input(exe: &Path, path: &str, start: u64) -> Command {
    let mut cmd = media::ffmpeg_command(exe);
    // Exclude playlists and indirect inputs, including files with a misleading extension.
    cmd.args([
        "-xerror",
        "-format_whitelist",
        "mp3,wav,flac,aac,mov,mp4,m4a,3gp,3g2,mj2,ogg,matroska,webm,avi,flv,asf",
    ]);
    if start > 0 {
        cmd.args(["-ss", &format!("{:.3}", start as f64 / 1000.)]);
    }
    cmd.args(["-i", path]);
    cmd
}

fn support(exe: &Path, flag: &str, required: &[&str]) -> bool {
    media::ffmpeg_command(exe)
        .arg(flag)
        .output()
        .is_ok_and(|out| {
            let list = String::from_utf8_lossy(&out.stdout);
            out.status.success()
                && required.iter().all(|name| {
                    list.lines()
                        .any(|line| line.split_whitespace().nth(1) == Some(*name))
                })
        })
}

// Poll independently from pipe reads so cancellation also unblocks a silent decoder.
fn wait_for_decoder(mut child: Child, task: &Job) -> bool {
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) if !task.cancelled() => thread::sleep(Duration::from_millis(40)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
        }
    }
}

fn measure(cmd: &mut Command, task: &Job) -> Result<Option<f64>> {
    task.check()?;
    let mut child = cmd
        .args([
            "-v",
            "error",
            "-nostats",
            "-progress",
            "pipe:1",
            "-map",
            "0:a:0",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-t",
            "86401",
            "-f",
            "null",
            "-",
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(err)?;
    let stdout = child.stdout.take().unwrap();
    let mut duration = None;
    let success = thread::scope(|scope| {
        let monitor = scope.spawn(move || wait_for_decoder(child, task));
        for line in BufReader::new(stdout)
            .lines()
            .map_while(std::result::Result::ok)
        {
            if let Some(time) = line.strip_prefix("out_time=") {
                duration = parse_hms(time);
            }
        }
        monitor.join().unwrap_or(false)
    });
    task.check()?;
    if !success {
        return Err("Could not measure audio duration.".into());
    }
    Ok(duration)
}

fn inspect(exe: &Path, path: &str, render: bool, task: &Job) -> Result<Source> {
    task.check()?;
    if !Path::new(path).is_absolute() || !Path::new(path).is_file() {
        return Err("Choose an existing local file.".into());
    }
    let out = input(exe, path, 0).output().map_err(err)?;
    task.check()?;
    let text = String::from_utf8_lossy(&out.stderr);
    let mut streams = text
        .lines()
        .map(str::trim)
        .filter(|s| s.starts_with("Stream #0:"));
    if !streams.clone().any(|s| s.contains("Audio: ")) {
        return Err("No readable audio track.".into());
    }
    let video = streams.any(|s| s.contains("Video: ") && !s.contains("(attached pic)"));
    // Raw ADTS and some VBR files have only a bitrate estimate. Decode to
    // the null muxer to measure the tail without retaining an audio copy.
    let duration = if !video && text.contains("Estimating duration from bitrate") {
        measure(&mut input(exe, path, 0), task)?
    } else {
        text.lines()
            .find_map(|s| parse_hms(s.trim().strip_prefix("Duration:")?.split(',').next()?))
    }
    .filter(|d| *d > 0. && *d <= 86400.)
    .ok_or("Choose media with a known duration up to 24 hours.")?;
    let render = render
        && video
        && support(exe, "-filters", &["ass"])
        && support(exe, "-encoders", &["libx264", "aac"]);
    task.check()?;
    Ok(Source {
        duration,
        video,
        render,
    })
}

#[tauri::command]
pub(crate) async fn caption_info(app: AppHandle, path: String, job: String) -> Result<Source> {
    let task = Job::start(&app, job)?;
    spawn_blocking(move || inspect(&find_ffmpeg(&app)?, &path, true, &task))
        .await
        .map_err(err)?
}

fn preview(exe: &Path, path: &str, start: u64, task: &Job) -> Result<Vec<u8>> {
    let info = inspect(exe, path, false, task)?;
    if start >= info.ms() {
        return Err("Preview must start within the media.".into());
    }
    let output = NamedTempFile::new().map_err(err)?;
    // Raw audio may have no seek table. Decode up to the requested sample
    // instead of asking the demuxer for an approximate byte offset.
    let mut cmd = input(exe, path, if info.video { start } else { 0 });
    if !info.video {
        cmd.args(["-ss", &format!("{:.3}", start as f64 / 1000.)]);
    }
    cmd.args(["-t", "30", "-map", "0:a:0", "-ac", "2", "-ar", "44100"]);
    if info.video {
        cmd.args([
            "-map",
            "0:V:0",
            "-vf",
            "fps=24,scale=640:360:force_original_aspect_ratio=decrease:force_divisible_by=2",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            "-maxrate",
            "2500k",
            "-bufsize",
            "5000k",
            "-c:a",
            "aac",
            "-f",
            "mp4",
        ]);
    } else {
        cmd.args(["-c:a", "pcm_s16le", "-f", "wav"]);
    }
    media::encode_job(
        &mut cmd,
        &output,
        task,
        (info.duration - start as f64 / 1000.).min(30.),
    )?;
    read_bytes(output.path(), 16 * 1024 * 1024)
}

#[tauri::command]
pub(crate) async fn preview_captions(
    app: AppHandle,
    path: String,
    start: u64,
    job: String,
) -> Result<tauri::ipc::Response> {
    let task = Job::start(&app, job)?;
    spawn_blocking(move || preview(&find_ffmpeg(&app)?, &path, start, &task))
        .await
        .map_err(err)?
        .map(tauri::ipc::Response::new)
}

fn pcm(bytes: &[u8]) -> Result<Vec<f32>> {
    if bytes.len() % 4 != 0 {
        return Err("Incomplete audio sample.".into());
    }
    bytes
        .chunks_exact(4)
        .map(|b| {
            let v = f32::from_le_bytes(b.try_into().unwrap());
            if v.is_finite() {
                Ok(v)
            } else {
                Err("Invalid audio sample.".into())
            }
        })
        .collect()
}

unsafe extern "C" fn canceled(data: *mut std::ffi::c_void) -> bool {
    // The job owns this flag throughout the synchronous state.full call.
    unsafe { (&*data.cast::<AtomicBool>()).load(Ordering::Acquire) }
}

pub(crate) fn recognize(
    exe: &Path,
    path: &str,
    language: Option<&str>,
    task: &Job,
    model: &models::VerifiedModel,
) -> Result<Vec<Cue>> {
    let source = inspect(exe, path, false, task)?;
    if language.is_some_and(|s| s.contains('\0') || whisper_rs::get_lang_id(s).is_none()) {
        return Err("Unsupported speech language.".into());
    }
    let ctx = WhisperContext::new_from_buffer_with_params(model.bytes(), Default::default())
        .map_err(err)?;
    let mut state = ctx.create_state().map_err(err)?;
    let token = task.token();
    let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
    params.set_language(language);
    params.set_print_progress(false);
    params.set_print_realtime(false);
    params.set_print_timestamps(false);
    params.set_no_context(true);
    params.set_token_timestamps(true);
    params.set_split_on_word(true);
    params.set_max_len(64);
    // Use the atomic directly. No allocation or mutable closure is shared across Whisper threads.
    unsafe {
        params.set_abort_callback(Some(canceled));
        params.set_abort_callback_user_data(std::sync::Arc::as_ptr(&token).cast_mut().cast());
    }
    task.check_sources()?;
    let mut child = input(exe, path, 0)
        .args([
            "-map",
            "0:a:0",
            "-ac",
            "1",
            "-af",
            "aresample=16000:async=1:first_pts=0",
            "-ar",
            "16000",
            "-f",
            "f32le",
            "pipe:1",
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(err)?;
    let mut audio = child.stdout.take().unwrap();
    // A single decoder keeps timestamps continuous across 30-second model windows.
    // Poll it independently so cancellation also interrupts a stalled read.
    let result = thread::scope(|scope| -> Result<Vec<Cue>> {
        let monitor = scope.spawn(move || wait_for_decoder(child, task));
        let cues = (|| {
            let mut cues = Vec::<Cue>::new();
            let mut offset = 0;
            loop {
                task.check()?;
                let mut bytes = Vec::new();
                (&mut audio)
                    .take(30 * 16000 * 4)
                    .read_to_end(&mut bytes)
                    .map_err(err)?;
                if bytes.is_empty() {
                    break;
                }
                let samples = pcm(&bytes)?;
                let decoded = offset + samples.len() as u64 / 16;
                // Allow for sub-frame rounding and codec padding only.
                if decoded > source.ms() + 250 {
                    return Err(
                        "Audio exceeds the reported duration. Remux the source first.".into(),
                    );
                }
                if offset >= source.ms() {
                    break;
                }
                let limit = source.ms().min(decoded);
                task.check()?;
                if samples.iter().any(|s| s.abs() > 0.0001) {
                    let inference = state.full(params.clone(), &samples);
                    task.check()?;
                    inference.map_err(err)?;
                    for line in state.as_iter() {
                        let text = line.to_string().trim().to_owned();
                        let start = (offset + line.start_timestamp().max(0) as u64 * 10)
                            .max(cues.last().map_or(0, |c| c.end));
                        let end = limit.min(offset + line.end_timestamp().max(0) as u64 * 10);
                        if end > start && !text.is_empty() {
                            cues.push(Cue { start, end, text });
                        }
                    }
                }
                offset += 30000;
                task.progress((limit as f64 / source.ms() as f64).min(0.99));
            }
            Ok::<_, String>(cues)
        })();
        drop(audio);
        let ok = monitor
            .join()
            .map_err(|_| "Could not monitor audio decoder.")?;
        task.check()?;
        let cues = cues?;
        if !ok {
            return Err("Audio decoding failed. No partial transcript was kept.".into());
        }
        Ok(cues)
    })?;
    if result.is_empty() {
        return Err("No speech detected.".into());
    }
    validate(&result, source.ms())?;
    task.progress(1.);
    Ok(result)
}

#[tauri::command]
pub(crate) async fn transcribe(
    app: AppHandle,
    path: String,
    language: Option<String>,
    job: String,
) -> Result<Vec<Cue>> {
    let task = Job::start(&app, job)?;
    spawn_blocking(move || {
        task.check()?;
        let model = models::acquire("speech")?;
        task.check_sources()?;
        let cues = recognize(
            &find_ffmpeg(&app)?,
            &path,
            language.as_deref(),
            &task,
            &model,
        )?;
        task.check_sources()?;
        Ok(cues)
    })
    .await
    .map_err(err)?
}

fn validate(cues: &[Cue], duration: u64) -> Result<()> {
    if cues.is_empty() {
        return Err("Add captions first.".into());
    }
    let mut previous = 0;
    for c in cues {
        if c.start < previous
            || c.end <= c.start
            || c.end > duration
            || c.text.trim().is_empty()
            || c.text.contains('\0')
        {
            return Err("Check for overlapping, empty or out-of-range cues.".into());
        }
        previous = c.end;
    }
    Ok(())
}

fn lines(text: &str) -> Vec<&str> {
    text.split(['\r', '\n'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect()
}

pub(crate) fn subtitles(cues: &[Cue], format: &str) -> Result<String> {
    let (mut out, sep) = match format {
        "srt" => (String::new(), ','),
        "vtt" => ("WEBVTT\n\n".into(), '.'),
        _ => return Err("Choose SRT, VTT or MP4.".into()),
    };
    let stamp = |ms: u64| {
        format!(
            "{:02}:{:02}:{:02}{sep}{:03}",
            ms / 3600000,
            ms / 60000 % 60,
            ms / 1000 % 60,
            ms % 1000
        )
    };
    for (i, c) in cues.iter().enumerate() {
        if format == "srt" {
            out.push_str(&format!("{}\n", i + 1));
        }
        let text = lines(&c.text)
            .join("\n")
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;");
        // Some SRT players also interpret inline ASS override blocks.
        let text = if format == "srt" {
            text.replace("{\\", "&#123;\\")
        } else {
            text
        };
        out.push_str(&format!(
            "{} --> {}\n{text}\n\n",
            stamp(c.start),
            stamp(c.end)
        ));
    }
    Ok(out)
}

#[derive(Deserialize)]
pub(crate) struct CaptionStyle {
    font: String,
    size: u8,
    color: String,
    position: String,
}

impl Default for CaptionStyle {
    fn default() -> Self {
        Self {
            font: "Arial".into(),
            size: 24,
            color: "#ffffff".into(),
            position: "bottom".into(),
        }
    }
}

fn ass_text(cues: &[Cue], style: &CaptionStyle) -> Result<String> {
    let CaptionStyle {
        font,
        size,
        color,
        position,
    } = style;
    if font.trim().is_empty()
        || font.contains([',', '\n', '\r', '\0'])
        || font.len() > 128
        || !(12..=48).contains(size)
        || color.len() != 7
        || !color.starts_with('#')
        || !color[1..].bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err("Invalid caption style.".into());
    }
    let align = match position.as_str() {
        "top" => 8,
        "bottom" => 2,
        _ => return Err("Choose top or bottom captions.".into()),
    };
    let bgr = format!("{}{}{}", &color[5..], &color[3..5], &color[1..3]);
    let mut out = format!("[Script Info]
ScriptType: v4.00+
PlayResY: 360
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,{font},{size},&H00{bgr},&H00FFFFFF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,1.5,0,{align},12,12,16,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n");
    let time = |cs: u64| {
        format!(
            "{}:{:02}:{:02}.{:02}",
            cs / 360000,
            cs / 6000 % 60,
            cs / 100 % 60,
            cs % 100
        )
    };
    // ASS uses centiseconds. Round both sides identically at shared boundaries.
    let ticks = |ms: u64| (ms + 5) / 10;
    for cue in cues {
        let (start, end) = (ticks(cue.start), ticks(cue.end));
        if start == end {
            return Err(
                "A cue becomes too short for MP4. Use at least 10 ms or export SRT or VTT.".into(),
            );
        }
        // Neutralize ASS escapes before inserting only our own hard line breaks.
        let text = lines(&cue.text)
            .into_iter()
            .map(|line| {
                line.replace('\\', "\\\u{200b}")
                    .replace('{', "\\{")
                    .replace('}', "\\}")
            })
            .collect::<Vec<_>>()
            .join("\\N");
        out.push_str(&format!(
            "Dialogue: 0,{},{},Default,,0,0,0,,{text}\n",
            time(start),
            time(end)
        ));
    }
    Ok(out)
}

fn write(
    exe: &Path,
    cues: &[Cue],
    source: &str,
    format: &str,
    style: Option<CaptionStyle>,
    target: &Path,
    task: &Job,
) -> Result<String> {
    task.check_sources()?;
    let video = format == "mp4";
    let info = inspect(exe, source, video, task)?;
    validate(cues, info.ms())?;
    if !target.is_absolute()
        || !target
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case(format))
    {
        return Err(format!("Choose a .{format} destination."));
    }
    let mut output = media::stage(target)?;
    if video {
        if !info.render {
            return Err(
                "MP4 requires video and FFmpeg with ass, libx264 and AAC. Use SRT or VTT instead."
                    .into(),
            );
        }
        let style = style.unwrap_or_default();
        if style.font != "Arial"
            && !crate::watermark::fonts()
                .get(&style.font)
                .is_some_and(|(path, _)| path.is_file())
        {
            return Err("Choose an installed caption font.".into());
        }
        // Neither user paths nor cue text ever enter filter syntax.
        let scratch = tempfile::tempdir().map_err(err)?;
        std::fs::write(scratch.path().join("captions.ass"), ass_text(cues, &style)?)
            .map_err(err)?;
        let mut cmd = input(exe, source, 0);
        cmd.current_dir(scratch.path()).args([
            "-abort_on",
            "empty_output_stream",
            "-map",
            "0:V:0",
            "-map",
            "0:a:0",
            "-vf",
            "pad=ceil(iw/2)*2:ceil(ih/2)*2,ass=filename=captions.ass",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-movflags",
            "+faststart",
            "-f",
            "mp4",
        ]);
        media::encode_job(&mut cmd, &output, task, info.duration)?;
        if !media::inspect(exe, output.path().to_str().ok_or("Invalid output path.")?)?.has_audio {
            return Err("Caption render lost audio.".into());
        }
    } else {
        output
            .write_all(subtitles(cues, format)?.as_bytes())
            .map_err(err)?;
    }
    task.check()?;
    let path = task.publish(output, target)?;
    task.progress(1.);
    Ok(path)
}

#[tauri::command]
pub(crate) async fn write_captions(
    app: AppHandle,
    cues: Vec<Cue>,
    source: String,
    format: String,
    style: Option<CaptionStyle>,
    target: String,
    job: String,
) -> Result<String> {
    let task = Job::start(&app, job)?;
    spawn_blocking(move || {
        write(
            &find_ffmpeg(&app)?,
            &cues,
            &source,
            &format,
            style,
            Path::new(&target),
            &task,
        )
    })
    .await
    .map_err(err)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, path::PathBuf};

    fn cue(start: u64, end: u64, text: &str) -> Cue {
        Cue {
            start,
            end,
            text: text.into(),
        }
    }

    #[test]
    fn captions_validate_and_escape_utf8() {
        let cues = [cue(1250, 2000, "<i>Été & 夏</i>\n\n-->\n{\\an8}\\N")];
        let srt = subtitles(&cues, "srt").unwrap();
        assert!(!srt.contains("{\\an8}"));
        assert!(srt
            .contains("1\n00:00:01,250 --> 00:00:02,000\n&lt;i&gt;Été &amp; 夏&lt;/i&gt;\n--&gt;"));
        assert!(subtitles(&cues, "vtt")
            .unwrap()
            .starts_with("WEBVTT\n\n00:00:01.250"));
        for bad in [
            vec![],
            vec![cue(0, 1, " ")],
            vec![cue(2, 2, "a")],
            vec![cue(0, 3, "a"), cue(2, 4, "b")],
            vec![cue(1, 3001, "x")],
        ] {
            assert!(validate(&bad, 3000).is_err());
        }
        assert!(validate(&cues, 3000).is_ok());
        let ass = ass_text(&cues, &CaptionStyle::default()).unwrap();
        assert!(!ass.contains("{\\an8}"));
        assert_eq!(ass.matches("Dialogue:").count(), 1);
    }

    #[test]
    fn captions_canceled_open_skips_probe() {
        let task = Job::test("captions-open");
        crate::jobs::cancel_job("captions-open".into()).unwrap();
        let result = inspect(Path::new("ffmpeg"), "missing.aac", true, &task);
        assert_eq!(result.err().as_deref(), Some("Canceled"));
    }

    #[test]
    fn captions_cancel_during_duration_measurement() {
        let task = Job::test("captions-measure");
        let mut cmd = media::ffmpeg_command(Path::new("ffmpeg"));
        cmd.args(["-re", "-f", "lavfi", "-i", "anullsrc=d=5"]);
        let start = std::time::Instant::now();
        thread::scope(|scope| {
            scope.spawn(|| {
                thread::sleep(Duration::from_millis(250));
                crate::jobs::cancel_job("captions-measure".into()).unwrap();
            });
            assert_eq!(measure(&mut cmd, &task).unwrap_err(), "Canceled");
        });
        assert!(start.elapsed() < Duration::from_secs(3));
    }

    #[test]
    fn captions_ass_rounds_shared_boundaries_together() {
        let style = CaptionStyle::default();
        let ass = ass_text(&[cue(0, 1255, "First"), cue(1255, 2000, "Second")], &style).unwrap();
        assert_eq!(ass.matches("0:00:01.26").count(), 2);
        assert!(ass_text(&[cue(1000, 1001, "Brief")], &style).is_err());
    }

    #[test]
    fn captions_cancel_and_reject_partial_pcm() {
        let task = Job::test("captions-cancel");
        crate::jobs::cancel_job("captions-cancel".into()).unwrap();
        assert_eq!(
            preview(Path::new("ffmpeg"), "bad", 0, &task).unwrap_err(),
            "Canceled"
        );
        assert!(pcm(&[0, 1, 2]).is_err());
        assert!(pcm(&f32::NAN.to_le_bytes()).is_err());
    }

    #[test]
    #[ignore = "Requires CIPHERLOOM_FIXTURES with speech model, samples and FFmpeg"]
    fn captions_offline_speech_and_video() {
        let base = PathBuf::from(std::env::var_os("CIPHERLOOM_FIXTURES").unwrap());
        let dir = tempfile::tempdir().unwrap();
        let task = Job::test("captions-offline");
        let exe = Path::new("ffmpeg");
        let file = |name: &str| {
            base.join("samples")
                .join(name)
                .to_string_lossy()
                .into_owned()
        };
        fs::copy(
            base.join("weights/ggml-tiny.bin"),
            dir.path().join("ggml-tiny.bin"),
        )
        .unwrap();
        let model = models::test_speech(dir.path()).unwrap();
        let speech = file("speech.wav");
        let aborted = Job::test("captions-stop");
        thread::scope(|scope| {
            scope.spawn(|| {
                thread::sleep(Duration::from_millis(500));
                crate::jobs::cancel_job("captions-stop".into()).unwrap();
            });
            assert_eq!(
                recognize(exe, &speech, None, &aborted, &model).unwrap_err(),
                "Canceled"
            );
        });
        let aac = dir.path().join("speech.aac");
        assert!(input(exe, &speech, 0)
            .args(["-c:a", "aac"])
            .arg(&aac)
            .output()
            .unwrap()
            .status
            .success());
        let aac = aac.to_str().unwrap();
        let duration = inspect(exe, aac, false, &task).unwrap().ms();
        assert!(
            (7750..7900).contains(&duration),
            "Decoded AAC length {duration} ms"
        );
        let cues = recognize(exe, aac, Some("en"), &task, &model).unwrap();
        assert!(cues.last().unwrap().end > 6000);
        validate(&cues, duration).unwrap();
        let delayed = dir.path().join("delayed.wav");
        assert!(input(exe, &speech, 0)
            .args(["-af", "adelay=30000:all=1"])
            .arg(&delayed)
            .output()
            .unwrap()
            .status
            .success());
        let cues = recognize(exe, delayed.to_str().unwrap(), Some("en"), &task, &model).unwrap();
        assert!(cues.first().unwrap().start >= 30000);
        validate(&cues, 37770).unwrap();
        let cues = recognize(exe, &speech, None, &task, &model).unwrap();
        assert!(cues.iter().any(|c| c.text.split_whitespace().count() > 3));
        validate(&cues, 7770).unwrap();
        assert!(
            recognize(exe, &file("silent.mp4"), Some("en"), &task, &model)
                .unwrap_err()
                .contains("audio")
        );
        assert!(preview(exe, &speech, 1250, &task)
            .unwrap()
            .starts_with(b"RIFF"));
        let clip = dir.path().join("it's [odd], vidéo.mp4");
        fs::copy(file("clip.mp4"), &clip).unwrap();
        let path = clip.to_str().unwrap();
        let cues = recognize(exe, path, Some("en"), &task, &model).unwrap();
        assert!(!cues.is_empty());
        assert!(preview(exe, path, 1250, &task).unwrap().len() > 10000);
        let target = dir.path().join("output.srt");
        fs::write(&target, "keep").unwrap();
        let saved = write(exe, &cues, path, "srt", None, &target, &task).unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), "keep");
        assert!(fs::read_to_string(saved).unwrap().contains("-->"));
        let original = fs::read(path).unwrap();
        let saved = write(exe, &cues, path, "mp4", None, &clip, &task).unwrap();
        assert_eq!(original, fs::read(path).unwrap());
        assert!(media::inspect(exe, &saved).unwrap().has_audio);
        assert!(fs::metadata(&saved).unwrap().len() > 10000);
    }
}
