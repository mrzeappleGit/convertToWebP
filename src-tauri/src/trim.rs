use crate::{find_ffmpeg, jobs::Job, media};
use serde::Deserialize;
use std::{collections::HashMap, path::Path};

#[derive(Deserialize)]
pub struct Clip {
    pub(crate) path: String,
    pub(crate) start: u64,
    pub(crate) end: u64,
}

const FPS: u64 = 30;
const MAX_CLIPS: usize = 16;

fn even(value: f64) -> u32 {
    (value / 2.).floor().max(1.) as u32 * 2
}

/// True only when FFmpeg reads the whole range cleanly and finds no picture in it.
fn is_empty_range(exe: &Path, clip: &Clip) -> bool {
    let duration = clip.end - clip.start;
    media::ffmpeg_command(exe)
        .args(["-v", "error", "-xerror", "-ss"])
        .arg(format!("{}ms", clip.start))
        .arg("-t")
        .arg(format!("{duration}ms"))
        .args(["-i", &clip.path, "-map", "0:V:0", "-frames:v", "1", "-vf"])
        .arg(format!("trim=end={duration}ms,scale=2:2"))
        .args(["-pix_fmt", "gray", "-f", "rawvideo", "pipe:1"])
        .output()
        .is_ok_and(|out| out.status.success() && out.stdout.is_empty())
}

fn write_join(exe: &Path, clips: &[Clip], target: &Path, task: &Job) -> Result<String, String> {
    let file = stage_join(exe, clips, target, task)?;
    let path = task.publish(file, target)?;
    task.progress(1.);
    Ok(path)
}

pub(crate) fn stage_join(
    exe: &Path,
    clips: &[Clip],
    target: &Path,
    task: &Job,
) -> Result<tempfile::NamedTempFile, String> {
    if clips.is_empty() || clips.len() > MAX_CLIPS {
        return Err(format!("Choose 1 to {MAX_CLIPS} clips."));
    }
    let mut sources = HashMap::new();
    let mut total = 0;
    for clip in clips {
        task.check_sources()?;
        if !sources.contains_key(&clip.path) {
            sources.insert(&clip.path, media::inspect(exe, &clip.path)?);
        }
        let duration = (sources[&clip.path].duration * 1000.).round() as u64;
        let length = clip.end.saturating_sub(clip.start);
        if length < 34 || clip.end > duration {
            return Err(format!("Choose at least 34 ms within {}.", clip.path));
        }
        if length > 86_400_000 - total {
            return Err("Keep the joined duration within 24 hours.".into());
        }
        total += length;
    }
    let first = &sources[&clips[0].path];
    let ratio = (4096. / first.width.max(first.height) as f64).min(1.);
    let width = even(first.width as f64 * ratio);
    let height = even(first.height as f64 * ratio);
    let mut cmd = media::ffmpeg_command(exe);
    cmd.args(["-xerror", "-filter_complex_threads", "2"]);
    let mut filters = String::new();
    let mut concat = String::new();
    let mut elapsed = 0;
    let mut frame_count = 0;
    for (i, clip) in clips.iter().enumerate() {
        let source = &sources[&clip.path];
        let scale = (width as f64 / source.width as f64).min(height as f64 / source.height as f64);
        let w = even(source.width as f64 * scale);
        let h = even(source.height as f64 * scale);
        let duration = clip.end - clip.start;
        // Round cumulative boundaries, not individual durations. At 30 fps
        // every frame occupies exactly 1600 stereo sample pairs at 48 kHz.
        elapsed += duration;
        let boundary = (elapsed * FPS + 500) / 1000;
        let frames = boundary - frame_count;
        let samples = frames * (48000 / FPS);
        frame_count = boundary;
        if i > 0 {
            cmd.args(["-protocol_whitelist", "file"]);
        }
        // Accurate input seek decodes from the preceding keyframe. FFmpeg
        // applies display rotation before our scale, retaining A/V offsets.
        cmd.args([
            "-threads",
            "2",
            "-ss",
            &format!("{}ms", clip.start),
            "-t",
            &format!("{duration}ms"),
            "-i",
            &clip.path,
        ]);
        filters.push_str(&format!(
            "[{i}:V:0]trim=end={duration}ms,tpad=stop_mode=clone:stop=1,\
             fps={FPS}:start_time=0:round=up,tpad=stop_mode=clone:stop={frames},trim=end_frame={frames},\
             setpts=N/({FPS}*TB),scale={w}:{h},setsar=1,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,\
             format=yuv420p,split[v{i}][check{i}];"
        ));
        if source.has_audio {
            filters.push_str(&format!(
                "[{i}:a:0]aresample=48000:async=1:first_pts=0,\
                aformat=sample_fmts=fltp:channel_layouts=stereo,apad=whole_len={samples},"
            ));
        } else {
            filters.push_str("anullsrc=r=48000:cl=stereo,aformat=sample_fmts=fltp,");
        }
        filters.push_str(&format!(
            "atrim=end_sample={samples},asetpts=N/SR/TB[a{i}];"
        ));
        concat.push_str(&format!("[v{i}][a{i}]"));
    }
    filters.push_str(&format!("{concat}concat=n={}:v=1:a=1[v][a]", clips.len()));
    cmd.args([
        "-abort_on",
        "empty_output_stream",
        "-filter_complex",
        &filters,
    ]);
    // A gap in one source can otherwise be masked by the other video frames
    // and the continuous audio clock. Require one picture on each branch.
    for i in 0..clips.len() {
        cmd.args([
            "-map",
            &format!("[check{i}]"),
            "-frames:v",
            "1",
            "-f",
            "null",
            "-",
        ]);
    }
    cmd.args([
        "-map",
        "[v]",
        "-map",
        "[a]",
        "-map_metadata",
        "-1",
        "-map_chapters",
        "-1",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-r",
        "30",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-movflags",
        "+faststart",
        "-f",
        "mp4",
    ]);
    let file = media::stage(target)?;
    let seconds = frame_count as f64 / FPS as f64;
    media::encode_job(&mut cmd, &file, task, seconds).map_err(|error| {
        // The null muxer may report EOF before the global stream check runs.
        // Before 5.1, FFmpeg's tpad filter crashes when it has no frame to clone.
        // Other crashes look the same, so check that a range really is empty.
        if error.to_ascii_lowercase().contains("empty output stream")
            || (error.contains("wrapped_avframe") && error.contains("before EOF"))
            || (error.contains("SIGSEGV") && clips.iter().any(|clip| is_empty_range(exe, clip)))
        {
            "A selected range contains no video frame. Extend the range or move its in point."
                .into()
        } else {
            error
        }
    })?;
    let info = media::inspect(exe, file.path().to_str().ok_or("Invalid output path.")?)?;
    if !info.has_audio
        || (info.duration - seconds).abs() > 0.05
        || (info.width, info.height) != (width, height)
    {
        return Err("Could not verify the joined video. Check the selected ranges.".into());
    }
    task.check_sources()?;
    Ok(file)
}

#[tauri::command]
pub async fn join_ranges(
    app: tauri::AppHandle,
    clips: Vec<Clip>,
    target: String,
    job: String,
) -> Result<String, String> {
    let task = Job::start(&app, job)?;
    tauri::async_runtime::spawn_blocking(move || {
        write_join(&find_ffmpeg(&app)?, &clips, Path::new(&target), &task)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::media::{encode_job, ffmpeg_command, inspect};
    use std::{fs, thread, time::Duration};

    fn ffmpeg() -> &'static Path {
        let bundled = if cfg!(windows) {
            Path::new(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../resources/ffmpeg.exe"
            ))
        } else {
            Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/../resources/ffmpeg"))
        };
        if bundled.is_file() {
            bundled
        } else {
            Path::new("ffmpeg")
        }
    }

    fn run(args: &[&str]) -> Vec<u8> {
        let result = ffmpeg_command(ffmpeg())
            .args(["-v", "error"])
            .args(args)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        result.stdout
    }

    fn clip(path: &str, start: u64, end: u64) -> Clip {
        Clip {
            path: path.into(),
            start,
            end,
        }
    }

    #[test]
    fn trim_selection_rotation_silence_mixed_rates_and_reorder() {
        let dir = tempfile::tempdir().unwrap();
        let path = |name: &str| dir.path().join(name).to_str().unwrap().to_owned();
        let source = path("tones.mp4");
        let silent = path("silent.mp4");
        let rotated = path("phone.mp4");
        run(&[
            "-f",
            "lavfi",
            "-i",
            "color=red:size=160x90:r=24:d=3,drawbox=c=green:t=fill:enable='between(t,1,1.99)',\
             drawbox=c=blue:t=fill:enable='gte(t,2)'",
            "-f",
            "lavfi",
            "-i",
            "sine=d=3",
            "-c:v",
            "libx264",
            &source,
        ]);
        run(&[
            "-f",
            "lavfi",
            "-i",
            "color=white:size=120x60:r=17:d=2",
            "-c:v",
            "libx264",
            &silent,
        ]);
        if String::from_utf8_lossy(&run(&["-h", "full"])).contains("-display_rotation") {
            run(&[
                "-display_rotation:v:0",
                "90",
                "-i",
                &silent,
                "-c",
                "copy",
                &rotated,
            ]);
        } else {
            run(&[
                "-i",
                &silent,
                "-c",
                "copy",
                "-metadata:s:v:0",
                "rotate=90",
                &rotated,
            ]);
        }
        assert_eq!(inspect(ffmpeg(), &rotated).unwrap().width, 60);
        let task = Job::test("trim-order");
        let target = dir.path().join("out.mp4");
        fs::write(&target, b"keep").unwrap();
        let cuts = [clip(&source, 1000, 2000), clip(&rotated, 0, 2000)];
        let out = write_join(ffmpeg(), &cuts, &target, &task).unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"keep");
        let output = inspect(ffmpeg(), &out).unwrap();
        assert!((output.duration - 3.0).abs() < 0.1);
        assert!(output.has_audio);
        assert_eq!((output.width, output.height), (160, 90));
        let frames = run(&[
            "-i", &out, "-an", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1",
        ]);
        assert_eq!(frames.len(), 90 * 160 * 90 * 3);
        for (i, frame) in frames.chunks_exact(160 * 90 * 3).enumerate() {
            let center = (160 * 45 + 80) * 3;
            if i < 30 {
                assert!(
                    frame[center] < 30 && frame[center + 1] > 95 && frame[center + 2] < 30,
                    "frame {i}"
                );
            } else {
                assert!(
                    frame[center] > 200 && frame[0] < 20 && frame[80 * 3] > 200,
                    "rotated frame {i}"
                );
            }
        }
        let audio = |file: &str| {
            run(&[
                "-i", file, "-vn", "-ac", "1", "-ar", "8000", "-f", "s16le", "pipe:1",
            ])
        };
        let samples = audio(&out);
        assert!(samples[1000..14000].iter().any(|v| *v != 0));
        assert!(samples[18000..47000].iter().all(|v| *v == 0));
        let reversed = write_join(
            ffmpeg(),
            &[clip(&rotated, 0, 2000), clip(&source, 1000, 2000)],
            &target,
            &task,
        )
        .unwrap();
        let info = inspect(ffmpeg(), &reversed).unwrap();
        assert_eq!((info.width, info.height), (60, 120));
        let samples = audio(&reversed);
        assert!(samples[..30000].iter().all(|v| *v == 0));
        assert!(samples[34000..47000].iter().any(|v| *v != 0));

        // At 17 fps the first two timestamps are 0 and ~59 ms.
        // A neighboring picture must not stand in for an empty range.
        let gap = dir.path().join("gap.mp4");
        let empty = [
            clip(&source, 0, 1000),
            clip(&rotated, 1, 35),
            clip(&source, 2000, 3000),
        ];
        let error = write_join(ffmpeg(), &empty, &gap, &task).unwrap_err();
        assert!(error.contains("no video frame"), "{error}");
        assert!(!gap.exists());
        assert!(is_empty_range(ffmpeg(), &empty[1]));
        assert!(!is_empty_range(ffmpeg(), &empty[0]));
        assert!(!is_empty_range(
            ffmpeg(),
            &clip(&path("missing.mp4"), 0, 1000)
        ));
        let short = [
            clip(&source, 0, 1000),
            clip(&rotated, 0, 34),
            clip(&source, 2000, 3000),
        ];
        let out = write_join(ffmpeg(), &short, &gap, &task).unwrap();
        let frames = run(&[
            "-i", &out, "-an", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1",
        ]);
        assert_eq!(frames.len(), 61 * 160 * 90 * 3);
        let pixel = (30 * 160 * 90 + 160 * 45 + 80) * 3;
        assert!(frames[pixel..pixel + 3].iter().all(|v| *v > 200));
    }

    #[test]
    fn trim_preserves_late_audio_and_pads_short_tracks() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("delayed.mp4");
        let path = file.to_str().unwrap();
        run(&[
            "-f",
            "lavfi",
            "-i",
            "testsrc2=s=160x90:d=3:r=25",
            "-itsoffset",
            "1",
            "-f",
            "lavfi",
            "-i",
            "sine=d=1",
            "-c:v",
            "libx264",
            path,
        ]);
        let out = write_join(
            ffmpeg(),
            &[clip(path, 500, 2500)],
            &dir.path().join("out.mp4"),
            &Job::test("trim-late"),
        )
        .unwrap();
        let samples = run(&[
            "-i", &out, "-vn", "-ac", "1", "-ar", "8000", "-f", "s16le", "pipe:1",
        ]);
        assert!(samples[..6000].iter().all(|v| *v == 0));
        assert!(samples[10000..22000].iter().any(|v| *v != 0));
        assert!(samples[26000..31000].iter().all(|v| *v == 0));
    }

    #[test]
    fn trim_rejects_invalid_ranges_before_writing() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("video.mp4");
        let path = file.to_str().unwrap();
        run(&["-f", "lavfi", "-i", "testsrc2=d=1", "-c:v", "libx264", path]);
        let task = Job::test("trim-invalid");
        for clips in [
            vec![],
            vec![clip(path, 50, 50)],
            vec![clip(path, 900, 800)],
            vec![clip(path, 0, 500), clip(path, 0, 1001)],
        ] {
            assert!(write_join(ffmpeg(), &clips, &dir.path().join("out.mp4"), &task).is_err());
        }
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn trim_cancel_only_owning_child_and_clean_stage() {
        let dir = tempfile::tempdir().unwrap();
        let run_slow = |id: &str, seconds: &str| {
            let task = Job::test(id);
            let mut cmd = ffmpeg_command(ffmpeg());
            cmd.args([
                "-re",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=s=160x90",
                "-t",
                seconds,
                "-c:v",
                "mpeg4",
                "-f",
                "mp4",
            ]);
            let file = crate::media::stage(&dir.path().join("out.mp4")).unwrap();
            encode_job(&mut cmd, &file, &task, 10.0)
        };
        thread::scope(|s| {
            let a = s.spawn(|| run_slow("trim-a", "10"));
            let b = s.spawn(|| run_slow("trim-b", "1.5"));
            for _ in 0..100 {
                if fs::read_dir(dir.path())
                    .unwrap()
                    .filter(|entry| entry.as_ref().unwrap().metadata().unwrap().len() > 0)
                    .count()
                    == 2
                {
                    break;
                }
                thread::sleep(Duration::from_millis(10));
            }
            crate::jobs::cancel_job("trim-a".into()).unwrap();
            assert_eq!(a.join().unwrap().unwrap_err(), "Canceled");
            b.join().unwrap().unwrap();
        });
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    #[test]
    #[ignore = "Set CIPHERLOOM_SAMPLES to the local speech and silent video fixture directory"]
    fn trim_real_samples() {
        let dir = tempfile::tempdir().unwrap();
        let fixtures = std::path::PathBuf::from(std::env::var_os("CIPHERLOOM_SAMPLES").unwrap());
        let speech = fixtures.join("clip.mp4");
        let silent = fixtures.join("silent.mp4");
        let clips = [
            clip(speech.to_str().unwrap(), 525, 1525),
            clip(silent.to_str().unwrap(), 0, 2000),
        ];
        let out = write_join(
            ffmpeg(),
            &clips,
            &dir.path().join("mix.mp4"),
            &Job::test("trim-real"),
        )
        .unwrap();
        let info = inspect(ffmpeg(), &out).unwrap();
        assert!(info.has_audio && (info.duration - 3.).abs() < 0.1);
        run(&["-xerror", "-i", &out, "-f", "null", "-"]);
    }
}
