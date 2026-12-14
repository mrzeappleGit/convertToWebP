use crate::{
    find_ffmpeg,
    jobs::Job,
    media::{encode_job, ffmpeg_command, stage},
    parse_hms,
};
use serde::{Deserialize, Serialize};
use std::{path::Path, process::Command};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    Mp3,
    Wav,
    Flac,
    Aac,
    Ogg,
}

impl Format {
    pub(crate) fn encoder(self) -> &'static str {
        match self {
            Self::Mp3 => "libmp3lame",
            Self::Wav => "pcm_s16le",
            Self::Flac => "flac",
            Self::Aac => "aac",
            Self::Ogg => "libvorbis",
        }
    }

    pub(crate) fn muxer(self) -> &'static str {
        match self {
            Self::Mp3 => "mp3",
            Self::Wav => "wav",
            Self::Flac => "flac",
            Self::Aac => "adts",
            Self::Ogg => "ogg",
        }
    }
}

fn parse_encoders(list: &str) -> Vec<Format> {
    [
        Format::Mp3,
        Format::Wav,
        Format::Flac,
        Format::Aac,
        Format::Ogg,
    ]
    .into_iter()
    .filter(|format| {
        list.lines().any(|line| {
            let mut columns = line.split_whitespace();
            columns.next().is_some_and(|flags| flags.starts_with('A'))
                && columns.next() == Some(format.encoder())
        })
    })
    .collect()
}

fn formats(exe: &Path) -> Result<Vec<Format>, String> {
    let out = ffmpeg_command(exe)
        .arg("-encoders")
        .output()
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err("Could not check local audio encoders.".into());
    }
    Ok(parse_encoders(&String::from_utf8_lossy(&out.stdout)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioOptions {
    pub(crate) format: Format,
    sample_rate: u32,
    channels: u8,
    bitrate: Option<u32>,
}

impl AudioOptions {
    pub(crate) fn validate(&self, available: &[Format]) -> Result<(), String> {
        if !available.contains(&self.format) {
            return Err(format!(
                "Local FFmpeg lacks the {} encoder.",
                self.format.encoder()
            ));
        }
        if !matches!(self.sample_rate, 44100 | 48000) || !matches!(self.channels, 1 | 2) {
            return Err("Select mono or stereo at 44.1 or 48 kHz.".into());
        }
        let valid = match self.format {
            Format::Mp3 => matches!(self.bitrate, Some(96 | 128 | 160 | 192 | 256 | 320)),
            Format::Aac => matches!(self.bitrate, Some(96 | 128 | 160 | 192 | 256)),
            Format::Ogg => matches!(self.bitrate, Some(96 | 128 | 160)),
            Format::Wav | Format::Flac => self.bitrate.is_none(),
        };
        if !valid {
            return Err("Invalid bitrate for this audio format.".into());
        }
        Ok(())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioInfo {
    pub(crate) duration: f64,
    sample_rate: u32,
    layout: String,
    codec: String,
}

fn audio_input(exe: &Path, input: &Path) -> Command {
    let mut cmd = ffmpeg_command(exe);
    cmd.args([
        "-format_whitelist",
        "mp3,wav,flac,aac,mov,mp4,m4a,3gp,3g2,mj2,ogg",
        "-i",
    ])
    .arg(input);
    cmd
}

pub(crate) fn probe(exe: &Path, input: &Path) -> Result<AudioInfo, String> {
    if !input.is_file() {
        return Err("Choose an existing audio file.".into());
    }
    // FFmpeg prints stream info to stderr and exits nonzero without an output.
    let result = audio_input(exe, input)
        .output()
        .map_err(|e| e.to_string())?;
    let text = String::from_utf8_lossy(&result.stderr);
    let duration = text
        .lines()
        .find_map(|line| {
            parse_hms(
                line.trim_start()
                    .strip_prefix("Duration:")?
                    .split(',')
                    .next()?,
            )
        })
        .filter(|v| v.is_finite() && *v > 0.)
        .unwrap_or(0.);
    let stream = text
        .lines()
        .map(str::trim)
        .filter(|line| line.starts_with("Stream #0:"))
        .find_map(|line| line.split_once("Audio: ").map(|(_, audio)| audio))
        .ok_or("No readable audio stream.")?;
    let mut fields = stream.split(',').map(str::trim);
    let codec = fields
        .next()
        .and_then(|field| field.split_whitespace().next())
        .ok_or("Unknown codec.")?;
    let sample_rate = fields
        .next()
        .and_then(|rate| rate.strip_suffix(" Hz"))
        .and_then(|rate| rate.parse().ok())
        .filter(|r| *r > 0)
        .ok_or("Unknown sample rate.")?;
    Ok(AudioInfo {
        duration,
        sample_rate,
        layout: fields.next().unwrap_or("unknown").into(),
        codec: codec.into(),
    })
}

fn write_audio(
    exe: &Path,
    input: &Path,
    options: AudioOptions,
    target: &Path,
    task: &Job,
) -> Result<String, String> {
    let file = stage_audio(exe, input, &options, target, task)?;
    let saved = task.publish(file, target)?;
    task.progress(1.);
    Ok(saved)
}

pub(crate) fn stage_audio(
    exe: &Path,
    input: &Path,
    options: &AudioOptions,
    target: &Path,
    task: &Job,
) -> Result<tempfile::NamedTempFile, String> {
    task.check_sources()?;
    options.validate(&formats(exe)?)?;
    let source = probe(exe, input)?;
    task.check_sources()?;
    let mut cmd = audio_input(exe, input);
    cmd.args([
        "-xerror",
        "-abort_on",
        "empty_output_stream",
        "-map",
        "0:a:0",
        "-c:a",
        options.format.encoder(),
        "-ar",
        &options.sample_rate.to_string(),
        "-ac",
        &options.channels.to_string(),
    ]);
    if let Some(kbps) = options.bitrate {
        cmd.args(["-b:a", &format!("{kbps}k")]);
    }
    cmd.args(["-f", options.format.muxer()]);
    let file = stage(target)?;
    encode_job(&mut cmd, &file, task, source.duration)?;
    let actual = probe(exe, file.path())?;
    let layout = if options.channels == 1 {
        "mono"
    } else {
        "stereo"
    };
    if actual.sample_rate != options.sample_rate || actual.layout != layout {
        return Err("Could not verify the exported audio format.".into());
    }
    task.check_sources()?;
    Ok(file)
}

pub(crate) const EXTENSIONS: &[&str] = &["mp3", "wav", "flac", "aac", "m4a", "ogg"];

#[tauri::command]
pub async fn pick_audio_files(app: tauri::AppHandle) -> Vec<String> {
    use tauri_plugin_dialog::DialogExt;
    app.dialog()
        .file()
        .set_title("Add audio files")
        .add_filter("Audio", EXTENSIONS)
        .blocking_pick_files()
        .unwrap_or_default()
        .into_iter()
        .map(|p| p.to_string())
        .collect()
}

#[tauri::command]
pub async fn audio_formats(app: tauri::AppHandle) -> Result<Vec<Format>, String> {
    tauri::async_runtime::spawn_blocking(move || formats(&find_ffmpeg(&app)?))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn audio_info(app: tauri::AppHandle, path: String) -> Result<AudioInfo, String> {
    tauri::async_runtime::spawn_blocking(move || probe(&find_ffmpeg(&app)?, Path::new(&path)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn convert_audio(
    app: tauri::AppHandle,
    path: String,
    settings: AudioOptions,
    target: String,
    job: String,
) -> Result<String, String> {
    let task = Job::start(&app, job)?;
    tauri::async_runtime::spawn_blocking(move || {
        write_audio(
            &find_ffmpeg(&app)?,
            Path::new(&path),
            settings,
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
    use std::fs;

    fn ffmpeg() -> &'static Path {
        let exe = Path::new(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../resources/ffmpeg.exe"
        ));
        if exe.is_file() {
            exe
        } else {
            Path::new("ffmpeg")
        }
    }

    fn run(args: &[&str]) -> Vec<u8> {
        let output = ffmpeg_command(ffmpeg())
            .args(["-v", "error", "-xerror"])
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        output.stdout
    }

    fn options(format: Format) -> AudioOptions {
        AudioOptions {
            format,
            sample_rate: 44100,
            channels: 1,
            bitrate: (!matches!(format, Format::Wav | Format::Flac)).then_some(128),
        }
    }

    #[test]
    fn validates_encoder_names_and_codec_settings() {
        let available = parse_encoders(
            " A....D pcm_s16le_planar\n A....D aac_mf (codec aac)\n V..... flac\n A....D libvorbis",
        );
        assert_eq!(available, [Format::Ogg]);
        assert!(options(Format::Mp3).validate(&available).is_err());
        for (format, rate) in [
            (Format::Aac, 320),
            (Format::Ogg, 256),
            (Format::Mp3, 145),
            (Format::Wav, 128),
            (Format::Flac, 192),
        ] {
            assert!(AudioOptions {
                bitrate: Some(rate),
                ..options(format)
            }
            .validate(&[format])
            .is_err());
        }
        let mp3 = [Format::Mp3];
        assert!(AudioOptions {
            channels: 3,
            ..options(mp3[0])
        }
        .validate(&mp3)
        .is_err());
        assert!(AudioOptions {
            sample_rate: 12,
            ..options(mp3[0])
        }
        .validate(&mp3)
        .is_err());
        assert!(AudioOptions {
            bitrate: None,
            ..options(mp3[0])
        }
        .validate(&mp3)
        .is_err());
    }

    #[test]
    fn converts_all_families_decodes_and_preserves_originals() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("voice.wav");
        if let Ok(samples) = std::env::var("CIPHERLOOM_SAMPLES") {
            fs::copy(Path::new(&samples).join("speech.wav"), &source).unwrap();
        } else {
            run(&[
                "-f",
                "lavfi",
                "-i",
                "sine=d=1:r=22050",
                "-ac",
                "2",
                source.to_str().unwrap(),
            ]);
        }
        let original = fs::read(&source).unwrap();
        let task = Job::test("audio-families");
        let m4a = dir.path().join("source.m4a");
        run(&[
            "-i",
            source.to_str().unwrap(),
            "-c:a",
            "aac",
            m4a.to_str().unwrap(),
        ]);
        let mut input = m4a;
        for (format, ext, codec) in [
            (Format::Mp3, "mp3", "mp3"),
            (Format::Flac, "flac", "flac"),
            (Format::Aac, "aac", "aac"),
            (Format::Ogg, "ogg", "vorbis"),
            (Format::Wav, "wav", "pcm_s16le"),
        ] {
            let target = source.with_extension(ext);
            let saved = write_audio(ffmpeg(), &input, options(format), &target, &task).unwrap();
            input = Path::new(&saved).to_owned();
            assert_ne!(input, source);
            let actual = probe(ffmpeg(), &input).unwrap();
            assert_eq!(actual.sample_rate, 44100);
            assert_eq!(actual.layout, "mono");
            assert_eq!(actual.codec, codec);
            assert!(run(&["-i", &saved, "-f", "s16le", "pipe:1"]).len() > 80000);
        }
        assert_eq!(input.file_name().unwrap(), "voice (2).wav");
        assert_eq!(fs::read(source).unwrap(), original);
    }

    #[test]
    fn cancellation_and_invalid_media_leave_no_outputs() {
        let dir = tempfile::tempdir().unwrap();
        let input = dir.path().join("broken.wav");
        fs::write(&input, b"not audio").unwrap();
        let task = Job::test("audio-stop");
        let convert = || {
            write_audio(
                ffmpeg(),
                &input,
                options(Format::Flac),
                &input.with_extension("flac"),
                &task,
            )
        };
        assert!(convert().is_err());
        crate::jobs::cancel_job("audio-stop".into()).unwrap();
        assert_eq!(convert().unwrap_err(), "Canceled");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
        assert_eq!(fs::read(input).unwrap(), b"not audio");
    }
}
