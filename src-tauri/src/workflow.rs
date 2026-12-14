//! Native operations only see pinned inputs, a private intermediate and the
//! approved destination. No editable graph or user-supplied scratch path crosses IPC.
use crate::{
    audio_convert::{self, AudioOptions, EXTENSIONS as AUDIO},
    background, captions,
    jobs::Job,
    media, metadata, models, queue, trim,
    variants::Variant,
    watermark::{Mark, WatermarkOptions},
};
use image::{DynamicImage, ImageFormat};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Arc,
};
use tauri::{async_runtime::spawn_blocking, AppHandle};
use tempfile::NamedTempFile;

type Result<T> = std::result::Result<T, String>;
const PHOTOS: &[&str] = &["jpg", "jpeg", "png", "gif", "bmp", "tif", "tiff", "webp"];
const VIDEO: &[&str] = &["mp4", "webm", "avi", "mkv", "mov", "flv", "wmv"];
pub(crate) fn supported(ext: &str) -> bool {
    ext == "svg" || PHOTOS.contains(&ext) || VIDEO.contains(&ext) || AUDIO.contains(&ext)
}

fn unicode(path: &Path) -> Result<&str> {
    path.to_str().ok_or_else(|| "Choose a Unicode path.".into())
}
fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn extension(path: &Path) -> String {
    path.extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
}

fn folder_files(dir: &Path, include_unsupported: bool) -> Result<Vec<PathBuf>> {
    if !dir.is_absolute() {
        return Err("Choose a local folder.".into());
    }
    let mut items = Vec::new();
    for entry in fs::read_dir(dir).map_err(error)? {
        let entry = entry.map_err(error)?;
        if entry.file_type().map_err(error)?.is_file()
            && (include_unsupported || supported(&extension(&entry.path())))
        {
            items.push(entry.path());
            if items.len() > 500 {
                return Err("Split this folder into selections of up to 500 files.".into());
            }
        }
    }
    items.sort();
    if items.is_empty() {
        return Err("No matching files in this folder.".into());
    }
    Ok(items)
}

#[tauri::command]
pub(crate) async fn workflow_files(
    app: AppHandle,
    folder: Option<PathBuf>,
    include_unsupported: Option<bool>,
) -> Result<Vec<PathBuf>> {
    use tauri_plugin_dialog::DialogExt;
    let all = include_unsupported.unwrap_or(false);
    if let Some(dir) = folder {
        return spawn_blocking(move || folder_files(&dir, all))
            .await
            .map_err(error)?;
    }
    let types = [PHOTOS, &["svg"], VIDEO, AUDIO].concat();
    let mut picker = app.dialog().file().set_title("Choose workflow files");
    if !all {
        picker = picker.add_filter("Images, SVG, video and audio", &types);
    }
    Ok(picker
        .blocking_pick_files()
        .unwrap_or_default()
        .into_iter()
        .map(|item| PathBuf::from(item.to_string()))
        .collect())
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Step {
    Condition {
        fact: String,
    },
    Trim {
        start: u64,
        end: u64,
    },
    Video {
        fmt: String,
        vc: String,
        ac: String,
        crf: u32,
        res: String,
    },
    Audio {
        options: AudioOptions,
    },
    Extract {
        format: String,
        bitrate: u32,
    },
    Frame {
        format: String,
        seconds: f64,
    },
    Captions {
        language: String,
        format: String,
    },
    Fit {
        width: u32,
        height: u32,
    },
    Resize {
        width: u32,
        height: u32,
    },
    Crop {
        width: u32,
        height: u32,
    },
    Convert {
        format: String,
        quality: u8,
        target_bytes: Option<u64>,
    },
    Metadata {
        allow_reencode: bool,
    },
    Background {
        format: String,
    },
    Watermark {
        options: WatermarkOptions,
    },
    Svgopt {
        precision: u8,
        remove_metadata: bool,
    },
    Rename {
        prefix: String,
        suffix: String,
        slug: bool,
        case_mode: String,
    },
    Export {
        folder: PathBuf,
        name: String,
    },
}

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Target {
    target: PathBuf,
    root: PathBuf,
    number: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    watch: Option<crate::watch::Trees>,
}

fn part(name: &str) -> bool {
    !name
        .chars()
        .any(|c| c.is_control() || r#"<>:"/\|?*"#.contains(c))
}

fn safe_name(file: &Path) -> Result<()> {
    let name = file.to_str().ok_or("Choose a Unicode filename.")?;
    let base = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_uppercase();
    if !part(name)
        || name.encode_utf16().count() > 255
        || base.is_empty()
        || matches!(
            base.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
        )
        || (base.starts_with("LPT") || base.starts_with("COM"))
            && base.chars().count() == 4
            && base.ends_with([
                '0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '¹', '²', '³',
            ])
    {
        return Err(format!(
            "Unsafe output filename {name}. Change Rename copy."
        ));
    }
    Ok(())
}

fn root(folder: &Path) -> Result<PathBuf> {
    if !folder.is_absolute()
        || !folder.is_dir()
        || folder
            .components()
            .any(|part| matches!(part, std::path::Component::ParentDir))
    {
        return Err("Choose an existing absolute destination folder.".into());
    }
    folder.canonicalize().map_err(error)
}

fn numbered(name: &Path, number: u32) -> Result<PathBuf> {
    let mut candidate = name.to_owned();
    if number > 1 {
        let mut stem = name.file_stem().ok_or("Missing filename.")?.to_owned();
        stem.push(format!(" ({number})."));
        stem.push(name.extension().ok_or("Missing extension.")?);
        candidate.set_file_name(stem);
    }
    safe_name(&candidate)?;
    Ok(candidate)
}

impl Step {
    fn needs_media(&self) -> bool {
        matches!(
            self,
            Self::Trim { .. }
                | Self::Video { .. }
                | Self::Audio { .. }
                | Self::Extract { .. }
                | Self::Frame { .. }
                | Self::Captions { .. }
        )
    }

    fn encoders(&self) -> Result<Vec<&'static str>> {
        Ok(match self {
            Self::Video {
                fmt,
                vc,
                ac,
                crf,
                res,
            } => {
                if *crf > 51 || !matches!(res.as_str(), "original" | "1080" | "720" | "480") {
                    return Err("Invalid CRF or resolution.".into());
                }
                let video = match (fmt.as_str(), vc.as_str()) {
                    ("mp4", "H.264") => "libx264",
                    ("mp4", "H.265 (HEVC)") => "libx265",
                    ("webm", "VP9") => "libvpx-vp9",
                    _ => return Err("Invalid video codec for this container.".into()),
                };
                let audio = match ac.as_str() {
                    "AAC" if fmt == "mp4" => "aac",
                    "Opus" => "libopus",
                    _ => return Err("Invalid audio codec for this container.".into()),
                };
                vec![video, audio]
            }
            Self::Trim { .. } => vec!["libx264", "aac"],
            Self::Extract { format, bitrate } => vec![match format.as_str() {
                "mp3" if matches!(bitrate, 96 | 128 | 160 | 192 | 256 | 320) => "libmp3lame",
                "wav" => "pcm_s16le",
                "flac" => "flac",
                _ => return Err("Invalid audio extraction settings.".into()),
            }],
            Self::Frame { format, .. } => vec![match format.as_str() {
                "png" => "png",
                "jpg" => "mjpeg",
                _ => return Err("Choose PNG or JPEG.".into()),
            }],
            Self::Audio { options } => {
                options.validate(&[options.format])?;
                vec![options.format.encoder()]
            }
            Self::Captions { .. } => vec!["pcm_f32le"],
            _ => vec![],
        })
    }

    // Pure validation and filename calculation shared by preview and execution.
    fn output_name(&self, name: &Path) -> Result<PathBuf> {
        let ext = extension(name);
        let mut output = name.to_owned();
        if !matches!(
            self,
            Self::Svgopt { .. }
                | Self::Rename { .. }
                | Self::Export { .. }
                | Self::Condition { .. }
        ) && !self.needs_media()
            && !PHOTOS.contains(&ext.as_str())
        {
            return Err(format!(
                "Expected a raster photo before this operation. Received {ext}."
            ));
        }
        match self {
            Self::Condition { fact } => match fact.as_str() {
                "type" | "bytes" => (),
                "width" | "height"
                    if PHOTOS.contains(&ext.as_str()) || VIDEO.contains(&ext.as_str()) =>
                {
                    ()
                }
                "duration" if VIDEO.contains(&ext.as_str()) || AUDIO.contains(&ext.as_str()) => (),
                _ => return Err(format!("{fact} is unavailable for {ext} files.")),
            },
            Self::Trim { .. } | Self::Video { .. } | Self::Extract { .. } | Self::Frame { .. } => {
                if !VIDEO.contains(&ext.as_str()) {
                    return Err("Choose a video before this operation.".into());
                }
                self.encoders()?;
                let next = match self {
                    Self::Trim { start, end }
                        if (34..=86_400_000).contains(&end.saturating_sub(*start)) =>
                    {
                        "mp4"
                    }
                    Self::Video { fmt, .. } => fmt,
                    Self::Extract { format, .. } => format,
                    Self::Frame { format, seconds } if seconds.is_finite() && *seconds >= 0. => {
                        format
                    }
                    _ => return Err("Invalid clip range or frame time.".into()),
                };
                output.set_extension(next);
            }
            Self::Audio { options } => {
                if !AUDIO.contains(&ext.as_str()) {
                    return Err("Choose audio or extract audio from a video first.".into());
                }
                self.encoders()?;
                output.set_extension(match options.format {
                    audio_convert::Format::Aac => "aac",
                    other => other.muxer(),
                });
            }
            Self::Captions { language, format } => {
                if !(AUDIO.contains(&ext.as_str()) || VIDEO.contains(&ext.as_str()))
                    || !matches!(format.as_str(), "srt" | "vtt")
                    || (!language.is_empty()
                        && (language.contains('\0') || whisper_rs::get_lang_id(language).is_none()))
                {
                    return Err("Choose a media file, speech language and SRT or VTT.".into());
                }
                output.set_extension(format);
            }
            Self::Fit { width, height }
            | Self::Resize { width, height }
            | Self::Crop { width, height } => {
                if !(1..=8192).contains(width)
                    || !(1..=8192).contains(height)
                    || width * height > 16_777_216
                {
                    return Err("Invalid workflow dimensions.".into());
                }
                output.set_extension("png");
            }
            Self::Convert {
                format,
                quality,
                target_bytes,
            } => {
                if !matches!(
                    format.as_str(),
                    "png" | "jpeg" | "jpegli" | "webp" | "avif" | "gif" | "bmp" | "tiff" | "ico"
                ) || *quality > 100
                    || target_bytes.is_some_and(|n| !(1024..=1_048_576_000_000).contains(&n))
                {
                    return Err("Invalid image conversion settings.".into());
                }
                output.set_extension(crate::map_format_ext(format));
            }
            Self::Metadata { .. } => {
                if !matches!(ext.as_str(), "jpg" | "jpeg" | "png" | "webp") {
                    return Err("Metadata cleanup requires JPEG, PNG or WebP.".into());
                }
            }
            Self::Watermark { options } => {
                if !(1..=100).contains(&options.opacity)
                    || !(1..=100).contains(&options.scale)
                    || options.margin_x > 8192
                    || options.margin_y > 8192
                {
                    return Err("Invalid watermark size, opacity or margins.".into());
                }
                match &options.mark {
                    Mark::Logo { path, hash } if path.is_absolute() && hash.is_some() => (),
                    Mark::Text {
                        text,
                        font,
                        hash: Some(_),
                        ..
                    } if !font.trim().is_empty()
                        && !text.trim().is_empty()
                        && text.chars().count() <= 80
                        && !text.chars().any(char::is_control) =>
                    {
                        ()
                    }
                    _ => return Err("Choose a verified logo or a font and text.".into()),
                }
                output.set_extension("png");
            }
            Self::Background { format } => {
                if !matches!(format.as_str(), "png" | "webp") {
                    return Err("Choose PNG or WebP.".into());
                }
                output.set_extension(format);
            }
            Self::Svgopt { precision, .. } => {
                if ext != "svg" || *precision > 8 {
                    return Err("Choose an SVG and precision 0–8.".into());
                }
            }
            Self::Rename {
                prefix,
                suffix,
                slug,
                case_mode,
            } => {
                if !part(prefix)
                    || !part(suffix)
                    || prefix.chars().count() > 128
                    || suffix.chars().count() > 128
                {
                    return Err("Enter a safe prefix and suffix.".into());
                }
                let case = match case_mode.as_str() {
                    "original" => "",
                    "lowercase" => "lower",
                    "UPPERCASE" => "upper",
                    "Title Case" => "title",
                    _ => return Err("Invalid filename case.".into()),
                };
                output = crate::compute_new_name(
                    name.to_str().ok_or("Invalid filename.")?,
                    &crate::RenameArgs {
                        folder_path: String::new(),
                        single_file_path: String::new(),
                        prefix: prefix.clone(),
                        suffix: suffix.clone(),
                        slug: *slug,
                        case_mode: case.into(),
                    },
                )
                .into();
            }
            Self::Export { name, .. } => {
                if name.trim().is_empty()
                    || name.chars().count() > 100
                    || name.chars().any(char::is_control)
                {
                    return Err("Provide a destination name.".into());
                }
            }
        }
        safe_name(&output)?;
        Ok(output)
    }
}

#[cfg(test)]
fn targets(paths: &[PathBuf], steps: &[Step]) -> Result<Vec<Target>> {
    plan(paths, steps, &mut HashSet::new(), None)
}

fn target_key(root: &Path, name: &Path) -> String {
    root.join(name).to_string_lossy().to_lowercase()
}

fn ffmpeg(exe: Option<&Path>) -> Result<&Path> {
    exe.ok_or_else(|| "Local FFmpeg is unavailable.".into())
}

// Probe inputs once per path. A trim produces a stereo track (silence when
// needed) and a frame-rounded duration. Recheck against actual stages at run time.
fn check_media(exe: &Path, source: &Path, steps: &[Step]) -> Result<()> {
    let ext = extension(source);
    let (mut duration, mut audio) = if VIDEO.contains(&ext.as_str()) {
        let info = media::inspect(exe, unicode(source)?)?;
        (info.duration, info.has_audio)
    } else if AUDIO.contains(&ext.as_str()) {
        (audio_convert::probe(exe, source)?.duration, true)
    } else {
        return Err("Choose a video or audio file.".into());
    };
    let mut transformed = false;
    for step in steps {
        // Original-file tests were resolved before planning. After a transform
        // the actual stage determines which route runs. Only that route should
        // validate its stream and range requirements against the new file.
        if transformed && matches!(step, Step::Condition { fact } if fact != "type") {
            break;
        }
        if !matches!(step, Step::Rename { .. } | Step::Condition { .. }) {
            transformed = true;
        }
        match step {
            Step::Trim { start, end } => {
                if *end > (duration * 1000.).round() as u64 || *start >= *end {
                    return Err("Trim range exceeds the clip duration.".into());
                }
                duration = ((end - start) as f64 * 0.03).round() / 30.;
                audio = true;
            }
            Step::Frame { seconds, .. } if !(0.0..=duration).contains(seconds) => {
                return Err("Choose a time within the clip.".into())
            }
            Step::Extract { .. } | Step::Captions { .. } if !audio => {
                return Err("No readable audio track.".into())
            }
            Step::Captions { .. } if duration <= 0. || duration > 86400. => {
                return Err("Choose media with a known duration up to 24 hours.".into())
            }
            Step::Condition { fact } if fact == "duration" && duration <= 0. => {
                return Err("Duration is unavailable.".into())
            }
            _ => (),
        }
    }
    Ok(())
}

#[cfg(test)]
fn plan(
    paths: &[PathBuf],
    steps: &[Step],
    reserved: &mut HashSet<String>,
    exe: Option<&Path>,
) -> Result<Vec<Target>> {
    plan_targets(paths, steps, reserved, exe, false)
}

fn plan_targets(
    paths: &[PathBuf],
    steps: &[Step],
    reserved: &mut HashSet<String>,
    exe: Option<&Path>,
    sample: bool,
) -> Result<Vec<Target>> {
    let Some((Step::Export { folder, .. }, middle)) = steps.split_last() else {
        return Err("Missing export.".into());
    };
    if steps.len() > 100
        || middle.iter().any(|s| matches!(s, Step::Export { .. }))
        || paths.is_empty()
        || paths.len() > 500
    {
        return Err("Invalid workflow path or batch size.".into());
    }
    let resolved = root(folder)?;
    let media_step = steps.iter().any(Step::needs_media);
    if media_step {
        let list = media::ffmpeg_command(ffmpeg(exe)?)
            .arg("-encoders")
            .output()
            .map_err(error)?;
        let encoders = String::from_utf8_lossy(&list.stdout);
        for step in middle {
            for codec in step.encoders()? {
                if !encoders
                    .lines()
                    .any(|s| s.split_whitespace().nth(1) == Some(codec))
                {
                    return Err(format!("Local FFmpeg lacks the {codec} encoder."));
                }
            }
        }
    }
    paths
        .iter()
        .map(|source| {
            let mut name = if sample {
                source
                    .file_name()
                    .ok_or("Missing example filename.")?
                    .into()
            } else {
                Stage::new(source)?.name
            };
            for step in steps {
                name = step.output_name(&name)?;
            }
            if !sample && (media_step || needs_probe(source, steps)) {
                check_media(ffmpeg(exe)?, source, steps)?;
            }
            for number in 1..=100_000 {
                let candidate = numbered(&name, number)?;
                let target = folder.join(&candidate);
                let key = target_key(&resolved, &candidate);
                if reserved.contains(&key) {
                    continue;
                }
                match target.symlink_metadata() {
                    Ok(_) => continue,
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
                    Err(e) => return Err(error(e)),
                }
                reserved.insert(key);
                return Ok(Target {
                    target,
                    root: resolved.clone(),
                    number,
                    watch: None,
                });
            }
            Err("Too many name collisions.".into())
        })
        .collect()
}

fn needs_probe(source: &Path, steps: &[Step]) -> bool {
    let ext = extension(source);
    (VIDEO.contains(&ext.as_str()) || AUDIO.contains(&ext.as_str()))
        && steps.iter().any(
            |s| matches!(s, Step::Condition {fact} if !matches!(fact.as_str(), "type" | "bytes")),
        )
}

#[tauri::command]
pub(crate) async fn workflow_targets(
    app: AppHandle,
    paths: Vec<PathBuf>,
    steps: Vec<Step>,
    reserved: Option<Vec<Target>>,
    sample: Option<bool>,
) -> Result<Vec<Target>> {
    spawn_blocking(move || {
        let exe = (steps.iter().any(Step::needs_media)
            || paths.iter().any(|p| needs_probe(p, &steps)))
        .then(|| crate::find_ffmpeg(&app))
        .transpose()?;
        let mut names = HashSet::new();
        for target in reserved.unwrap_or_default() {
            names.insert(target_key(
                &target.root,
                Path::new(target.target.file_name().ok_or("Missing reserved name.")?),
            ));
        }
        plan_targets(
            &paths,
            &steps,
            &mut names,
            exe.as_deref(),
            sample.unwrap_or(false),
        )
    })
    .await
    .map_err(error)?
}

#[derive(Default, Serialize)]
pub(crate) struct Facts {
    #[serde(rename = "type")]
    extension: String,
    bytes: u64,
    width: Option<u32>,
    height: Option<u32>,
    duration: Option<f64>,
}

#[tauri::command]
pub(crate) async fn workflow_facts(
    app: AppHandle,
    sources: Vec<queue::SourceStamp>,
    fact: String,
) -> Result<Vec<Facts>> {
    spawn_blocking(move || {
        if sources.is_empty() || sources.len() > 500 {
            return Err("Choose up to 500 input files.".into());
        }
        let mut exe = None;
        sources
            .iter()
            .map(|source| {
                let stamps = std::slice::from_ref(source);
                queue::verify(stamps)?;
                let stage = Stage::new(Path::new(&source.path))?;
                let ext = extension(&stage.name);
                if exe.is_none() && (VIDEO.contains(&ext.as_str()) || AUDIO.contains(&ext.as_str()))
                {
                    exe = Some(crate::find_ffmpeg(&app)?);
                }
                let result = stage.facts(&fact, exe.as_deref())?;
                queue::verify(stamps)?;
                Ok(result)
            })
            .collect()
    })
    .await
    .map_err(error)?
}

#[derive(Default, Serialize)]
pub(crate) struct ResultInfo {
    facts: Option<Facts>,
    output: Option<String>,
    skipped: Option<String>,
    retained: Vec<String>,
    removed: Vec<String>,
}

#[derive(Clone)]
pub(crate) struct Stage {
    source: PathBuf,
    name: PathBuf,
    file: Option<Arc<NamedTempFile>>,
}

impl Stage {
    fn new(source: &Path) -> Result<Self> {
        let ext = extension(source);
        if !source.is_absolute() || !source.is_file() || !supported(&ext) {
            return Err(format!(
                "Choose a supported image, SVG, audio or video. Check {}.",
                source.display()
            ));
        }
        let name = source.file_name().ok_or("Missing source filename.")?.into();
        Ok(Self {
            source: source.to_owned(),
            name,
            file: None,
        })
    }

    fn path(&self) -> &Path {
        self.file
            .as_ref()
            .map_or(self.source.as_path(), |f| f.path())
    }

    fn facts(&self, fact: &str, exe: Option<&Path>) -> Result<Facts> {
        let path = self.path();
        let ext = extension(&self.name);
        let mut result = Facts {
            extension: ext.clone(),
            bytes: fs::metadata(path).map_err(error)?.len(),
            ..Default::default()
        };
        match fact {
            "type" | "bytes" => (),
            "width" | "height" if PHOTOS.contains(&ext.as_str()) => {
                let (w, h) = background::read(path)?.pixels.dimensions();
                result.width = Some(w);
                result.height = Some(h);
            }
            "width" | "height" | "duration" if VIDEO.contains(&ext.as_str()) => {
                let info = media::inspect(ffmpeg(exe)?, unicode(path)?)?;
                result.width = Some(info.width);
                result.height = Some(info.height);
                result.duration = Some(info.duration);
            }
            "duration" if AUDIO.contains(&ext.as_str()) => {
                let duration = audio_convert::probe(ffmpeg(exe)?, path)?.duration;
                if duration <= 0. {
                    return Err("Duration is unavailable.".into());
                }
                result.duration = Some(duration);
            }
            _ => return Err(format!("{fact} is unavailable for {ext} files.")),
        }
        Ok(result)
    }

    #[cfg(test)]
    fn apply(
        &mut self,
        step: &Step,
        target: &Target,
        svg: Option<String>,
        job: &Job,
    ) -> Result<ResultInfo> {
        self.apply_with(step, Some(target), svg, job, None)
    }

    fn apply_with(
        &mut self,
        step: &Step,
        target: Option<&Target>,
        svg: Option<String>,
        job: &Job,
        exe: Option<&Path>,
    ) -> Result<ResultInfo> {
        job.check_sources()?;
        let name = step.output_name(&self.name)?;
        let path = self.path();
        let mut info = ResultInfo::default();
        let stage = match step {
            Step::Condition { fact } => {
                info.facts = Some(self.facts(fact, exe)?);
                return Ok(info);
            }
            Step::Trim { start, end } => {
                let clip = trim::Clip {
                    path: unicode(path)?.into(),
                    start: *start,
                    end: *end,
                };
                trim::stage_join(
                    ffmpeg(exe)?,
                    &[clip],
                    &std::env::temp_dir().join(&name),
                    job,
                )?
            }
            Step::Audio { options } => audio_convert::stage_audio(
                ffmpeg(exe)?,
                path,
                options,
                &std::env::temp_dir().join(&name),
                job,
            )?,
            Step::Extract { format, bitrate } => media::stage_audio(
                ffmpeg(exe)?,
                unicode(path)?,
                format,
                *bitrate,
                &std::env::temp_dir().join(&name),
                job,
            )?,
            Step::Video { fmt, crf, res, .. } => {
                let exe = ffmpeg(exe)?;
                let input = media::inspect(exe, unicode(path)?)?;
                let codecs = step.encoders()?;
                let mut cmd = media::ffmpeg_command(exe);
                cmd.args(["-xerror", "-abort_on", "empty_output_stream", "-i"])
                    .arg(path)
                    .args([
                        "-map",
                        "0:V:0",
                        "-map",
                        "0:a:0?",
                        "-c:v",
                        codecs[0],
                        "-c:a",
                        codecs[1],
                        "-crf",
                        &crf.to_string(),
                    ]);
                if res != "original" {
                    cmd.args(["-vf", &format!("scale=-2:{res}")]);
                }
                let file = NamedTempFile::new().map_err(error)?;
                media::encode_job(cmd.args(["-f", fmt]), &file, job, input.duration)?;
                let actual = media::inspect(exe, unicode(file.path())?)?;
                if input.has_audio != actual.has_audio
                    || (res == "original"
                        && (input.width, input.height) != (actual.width, actual.height))
                    || (res != "original" && actual.height.to_string() != *res)
                {
                    return Err("Could not verify converted video dimensions or audio.".into());
                }
                file
            }
            Step::Frame { seconds, format } => {
                let bytes = media::capture(ffmpeg(exe)?, unicode(path)?, *seconds, format, false)?;
                let mut file = NamedTempFile::new().map_err(error)?;
                file.write_all(&bytes).map_err(error)?;
                file
            }
            Step::Captions { language, format } => {
                let model = models::acquire("speech")?;
                job.check_sources()?;
                let cues = captions::recognize(
                    ffmpeg(exe)?,
                    unicode(path)?,
                    (!language.is_empty()).then_some(language.as_str()),
                    job,
                    &model,
                )?;
                let mut file = NamedTempFile::new().map_err(error)?;
                file.write_all(captions::subtitles(&cues, format)?.as_bytes())
                    .map_err(error)?;
                file
            }
            Step::Export { folder, .. } => {
                let target = target.ok_or("Missing destination.")?;
                let expected = folder.join(numbered(&name, target.number)?);
                if target.number == 0
                    || target.number > 100_000
                    || expected != target.target
                    || root(folder)? != target.root
                {
                    return Err("Destination changed. Preview the workflow again.".into());
                }
                let guard = || {
                    target
                        .watch
                        .as_ref()
                        .map(|w| w.guard(&self.source, folder))
                        .transpose()
                };
                let mut file = {
                    let _approval = guard()?;
                    NamedTempFile::new_in(folder).map_err(error)?
                };
                let mut reader = fs::File::open(path).map_err(error)?;
                // A media export can be several gigabytes. Check cancellation
                // between chunks instead of blocking quit on the entire copy.
                let mut buffer = vec![0; 1024 * 1024];
                loop {
                    job.check()?;
                    let len = reader.read(&mut buffer).map_err(error)?;
                    if len == 0 {
                        break;
                    }
                    file.write_all(&buffer[..len]).map_err(error)?;
                }
                if root(folder)? != target.root {
                    return Err("Destination changed. Preview again.".into());
                }
                let _approval = guard()?;
                info.output = Some(job.publish(file, &expected)?);
                return Ok(info);
            }
            Step::Rename { .. } => {
                self.name = name;
                return Ok(info);
            }
            Step::Metadata { allow_reencode } => {
                match metadata::clean_stage(
                    path,
                    &std::env::temp_dir().join(&name),
                    *allow_reencode,
                )? {
                    metadata::CleanStage::Verified(file, retained, removed) => {
                        info.retained = retained;
                        info.removed = removed;
                        file
                    }
                    metadata::CleanStage::Skipped(reason) => {
                        job.check_sources()?;
                        info.skipped = Some(reason);
                        return Ok(info);
                    }
                }
            }
            Step::Svgopt {
                remove_metadata, ..
            } => {
                let data = svg.ok_or("Missing optimized SVG.")?;
                if data.is_empty()
                    || data.len() > 1024 * 1024
                    || *remove_metadata && data.contains("<metadata>")
                {
                    return Err("Invalid optimized SVG.".into());
                }
                let mut file = NamedTempFile::new().map_err(error)?;
                file.write_all(data.as_bytes()).map_err(error)?;
                file
            }
            Step::Convert {
                format,
                quality,
                target_bytes,
            } => {
                let image = DynamicImage::ImageRgba8(background::read(path)?.pixels);
                let bytes = match target_bytes {
                    Some(bytes) => crate::fit_image_to_target(&image, format, *bytes)?,
                    None => crate::encode_image_to_memory(&image, format, *quality)?,
                };
                let mut file = NamedTempFile::new().map_err(error)?;
                file.write_all(&bytes).map_err(error)?;
                file
            }
            _ => {
                let pixels = match step {
                    Step::Watermark { options } => options.render(path, None, job)?,
                    Step::Background { .. } => background::automatic_cutout(path, job)?,
                    Step::Fit { width, height } => {
                        let src = background::read(path)?.pixels;
                        if src.width() <= *width && src.height() <= *height {
                            src
                        } else {
                            Variant::fit_image(&src, *width, *height, job)?
                        }
                    }
                    Step::Crop { width, height } => Variant {
                        width: *width,
                        height: *height,
                        focus: [0.5; 2],
                        fit: false,
                        padding: [0; 4],
                    }
                    .render(&background::read(path)?.pixels, job)?,
                    Step::Resize { width, height } => image::imageops::resize(
                        &background::read(path)?.pixels,
                        *width,
                        *height,
                        image::imageops::FilterType::Lanczos3,
                    ),
                    _ => unreachable!(),
                };
                let mut file = NamedTempFile::new().map_err(error)?;
                pixels
                    .write_to(
                        file.as_file_mut(),
                        ImageFormat::from_path(&name).map_err(error)?,
                    )
                    .map_err(error)?;
                file
            }
        };
        job.check_sources()?;
        self.file = Some(Arc::new(stage));
        self.name = name;
        Ok(info)
    }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn workflow_step(
    app: AppHandle,
    job: String,
    path: PathBuf,
    step: Step,
    target: Option<Target>,
    svg: Option<String>,
    restore: Option<String>,
    share: Option<String>,
) -> Result<ResultInfo> {
    let task = Job::start(&app, job.clone())?;
    spawn_blocking(move || {
        let slot = queue::workflow(&job, &path)?;
        if let Step::Watermark {
            options:
                WatermarkOptions {
                    mark: Mark::Logo { path, .. },
                    ..
                },
        } = &step
        {
            queue::workflow(&job, path)?;
        }
        // Never hold multiple leases at once. Branches clone a read-only
        // file handle and replace their own stage on the next transformation.
        let restored = if let Some(snapshot) = restore {
            let previous = queue::workflow(&snapshot, &path)?;
            let state = previous.lock().map_err(|_| "Workflow step interrupted.")?;
            Some(state.clone().ok_or("Shared stage expired.")?)
        } else {
            None
        };
        let shared = share.map(|id| queue::workflow(&id, &path)).transpose()?;
        let mut state = slot.lock().map_err(|_| "Workflow step interrupted.")?;
        if restored.is_some() {
            *state = restored;
        }
        if state.is_none() {
            *state = Some(Stage::new(&path)?);
        }
        let stage = state.as_mut().unwrap();
        if stage.source != path {
            return Err("Workflow input changed.".into());
        }
        let exe = (step.needs_media() || needs_probe(&stage.name, std::slice::from_ref(&step)))
            .then(|| crate::find_ffmpeg(&app))
            .transpose()?;
        let result = stage.apply_with(&step, target.as_ref(), svg, &task, exe.as_deref())?;
        if let Some(shared) = shared {
            let snapshot = stage.clone();
            drop(state);
            let mut dest = shared.lock().map_err(|_| "Workflow step interrupted.")?;
            if dest.is_some() {
                return Err("Shared stage already exists.".into());
            }
            *dest = Some(snapshot);
        }
        Ok(result)
    })
    .await
    .map_err(error)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn watch_queued_export_cannot_enter_a_new_watch() {
        use crate::watch::{watch_prepare, watch_stop, Trees};
        let root = tempfile::tempdir().unwrap();
        let input = root.path().join("input");
        let output = root.path().join("approved");
        let other = root.path().join("other");
        for dir in [&input, &output, &other] {
            fs::create_dir(dir).unwrap();
        }
        let source = input.join("fresh.png");
        image::RgbImage::new(16, 9).save(&source).unwrap();
        let steps: Vec<Step> = serde_json::from_value(json!([
            {"kind":"export","folder":output,"name":"Copy"}
        ]))
        .unwrap();
        let examples = plan_targets(
            &[PathBuf::from("Example.png")],
            &steps,
            &mut HashSet::new(),
            None,
            true,
        )
        .unwrap();
        assert!(!examples[0].target.exists());
        let mut target = targets(std::slice::from_ref(&source), &steps)
            .unwrap()
            .remove(0);
        target.watch = Some(Trees::resolve(&input, std::slice::from_ref(&output)).unwrap());
        let trees = Trees::resolve(&output, std::slice::from_ref(&other)).unwrap();
        let job = Job::test("watch-approved-destination");
        let mut stage = Stage::new(&source).unwrap();
        tauri::async_runtime::block_on(watch_prepare(
            "watch-two".into(),
            Some("session-two".into()),
            output.clone(),
            vec![other],
            vec!["png".into()],
            Some(trees),
        ))
        .unwrap();
        let result = stage.apply(&steps[0], &target, None, &job);
        tauri::async_runtime::block_on(watch_stop("watch-two".into(), "session-two".into()));
        assert!(result.is_err());
        assert_eq!(fs::read_dir(&output).unwrap().count(), 0);
        stage.apply(&steps[0], &target, None, &job).unwrap();
        assert_eq!(
            fs::read(&target.target).unwrap(),
            fs::read(&source).unwrap()
        );
    }

    #[test]
    fn workflow_privacy_includes_explicit_skips_and_reports_only_verified_metadata() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path();
        let plain = folder.join("a.png");
        let disguised = folder.join("b.jpg");
        let notes = folder.join("notes.txt");
        image::RgbImage::new(16, 9).save(&plain).unwrap();
        fs::copy(&plain, &disguised).unwrap();
        fs::write(&notes, "notes").unwrap();
        fs::create_dir(folder.join("ignore")).unwrap();
        assert_eq!(
            folder_files(folder, false).unwrap(),
            [plain.clone(), disguised.clone()]
        );
        assert_eq!(
            folder_files(folder, true).unwrap(),
            [plain.clone(), disguised.clone(), notes]
        );
        let steps: Vec<Step> = serde_json::from_value(json!([
            {"kind":"condition","fact":"type"},
            {"kind":"metadata","allowReencode":false},
            {"kind":"export","folder":folder,"name":"Clean"}
        ]))
        .unwrap();
        let targets = targets(&[plain.clone(), disguised.clone()], &steps).unwrap();
        let job = Job::test("workflow-privacy");
        let mut stage = Stage::new(&plain).unwrap();
        stage.apply(&steps[0], &targets[0], None, &job).unwrap();
        let info = stage.apply(&steps[1], &targets[0], None, &job).unwrap();
        assert!(info.skipped.is_none());
        assert!(info.retained.iter().any(|v| v.contains("16 × 9")));
        stage.apply(&steps[2], &targets[0], None, &job).unwrap();
        assert_eq!(
            image::image_dimensions(&targets[0].target).unwrap(),
            (16, 9)
        );
        let mut other = Stage::new(&disguised).unwrap();
        let info = other.apply(&steps[1], &targets[1], None, &job).unwrap();
        assert!(info.skipped.is_some());
        assert!(info.retained.is_empty());
        assert!(!targets[1].target.exists());
        assert_eq!(fs::read(&plain).unwrap(), fs::read(&disguised).unwrap());
    }

    #[test]
    fn workflow_current_facts_shared_stage_and_reserved_targets() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("photo.png");
        image::RgbaImage::new(64, 32).save(&source).unwrap();
        let steps: Vec<Step> = serde_json::from_value(json!([
            {"kind":"resize","width":24,"height":12},
            {"kind":"condition","fact":"width"},
            {"kind":"export","folder":dir.path(),"name":"Proof"}
        ]))
        .unwrap();
        let mut reserved = HashSet::new();
        let target = plan(&[source.clone()], &steps, &mut reserved, None)
            .unwrap()
            .remove(0);
        let next = plan(&[source.clone()], &steps, &mut reserved, None)
            .unwrap()
            .remove(0);
        assert_ne!(target.target, next.target);
        let job = Job::test("facts");
        let mut stage = Stage::new(&source).unwrap();
        stage.apply(&steps[0], &target, None, &job).unwrap();
        let sibling = stage.clone();
        let temporary = stage.file.as_ref().unwrap().path().to_owned();
        let result = stage.apply(&steps[1], &target, None, &job).unwrap();
        assert_eq!(result.facts.unwrap().width, Some(24));
        assert_eq!(
            stage.facts("bytes", None).unwrap().bytes,
            fs::metadata(&temporary).unwrap().len()
        );
        assert!(stage.facts("duration", None).is_err());
        drop(stage);
        assert!(temporary.exists());
        drop(sibling);
        assert!(!temporary.exists());
    }

    #[test]
    fn workflow_media_oriented_frame_trim_video_extract_and_audio() {
        let dir = tempfile::tempdir().unwrap();
        let exe = Path::new(env!("CARGO_MANIFEST_DIR")).join("../resources/ffmpeg.exe");
        let exe = if exe.is_file() {
            exe.as_path()
        } else {
            Path::new("ffmpeg")
        };
        let clip = dir.path().join("clip.mp4");
        let source = dir.path().join("rotated.mp4");
        assert!(crate::media::ffmpeg_command(exe)
            .args([
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=160x120:rate=30:duration=2",
                "-f",
                "lavfi",
                "-i",
                "sine=d=2",
                "-c:v",
                "libx264",
                "-c:a",
                "aac"
            ])
            .arg(&clip)
            .output()
            .unwrap()
            .status
            .success());
        let mut rotate = media::ffmpeg_command(exe);
        let help = media::ffmpeg_command(exe)
            .args(["-h", "full"])
            .output()
            .unwrap();
        if String::from_utf8_lossy(&help.stdout).contains("-display_rotation") {
            rotate
                .args(["-display_rotation:v:0", "90", "-i"])
                .arg(&clip)
                .args(["-c", "copy"]);
        } else {
            rotate
                .arg("-i")
                .arg(&clip)
                .args(["-c", "copy", "-metadata:s:v:0", "rotate=90"]);
        }
        assert!(rotate.arg(&source).output().unwrap().status.success());
        let facts = Stage::new(&source)
            .unwrap()
            .facts("width", Some(exe))
            .unwrap();
        assert_eq!((facts.width, facts.height), (Some(120), Some(160)));
        assert_eq!(facts.duration, Some(2.));
        let original = fs::read(&source).unwrap();
        let job = Job::test("workflow-media");
        let export = json!({"kind":"export","folder":dir.path(),"name":"Media"});
        let run = |operations| -> Result<String> {
            let steps: Vec<Step> = serde_json::from_value(operations).unwrap();
            let target = plan(&[source.clone()], &steps, &mut HashSet::new(), Some(exe))?.remove(0);
            let mut stage = Stage::new(&source)?;
            let mut result = ResultInfo::default();
            for step in &steps {
                result = stage.apply_with(step, Some(&target), None, &job, Some(exe))?;
            }
            result.output.ok_or("No output".into())
        };
        assert!(run(json!([{"kind":"frame","format":"jpg","seconds":3.0},export])).is_err());
        assert!(run(json!([{"kind":"trim","start":0,"end":2100},export])).is_err());
        let estimated: Vec<Step> = serde_json::from_value(json!([
            {"kind":"video","fmt":"mp4","vc":"H.264","ac":"AAC","crf":23,"res":"original"},
            {"kind":"condition","fact":"duration"},
            {"kind":"trim","start":0,"end":10000},export
        ]))
        .unwrap();
        // An intermediate duration decides whether this trim ever applies.
        assert!(plan(
            std::slice::from_ref(&source),
            &estimated,
            &mut HashSet::new(),
            Some(exe)
        )
        .is_ok());
        // A selected trim must still reject a too-short clip.
        let mut stage = Stage::new(&source).unwrap();
        assert!(stage
            .apply_with(&estimated[2], None, None, &job, Some(exe))
            .is_err());
        let frame = run(json!([{"kind":"frame","format":"png","seconds":0.5},export])).unwrap();
        assert_eq!(image::image_dimensions(frame).unwrap(), (120, 160));
        let movie = run(json!([{"kind":"trim","start":200,"end":1200},
            {"kind":"video","fmt":"mp4","vc":"H.264","ac":"AAC","crf":23,"res":"original"},export]))
        .unwrap();
        let info = crate::media::inspect(exe, &movie).unwrap();
        assert_eq!((info.width, info.height), (120, 160));
        assert!((info.duration - 1.).abs() < 0.15);
        let audio = run(json!([{"kind":"extract","format":"wav","bitrate":128},
            {"kind":"audio","options":{"format":"mp3","sampleRate":44100,"channels":2,"bitrate":128}},export])).unwrap();
        assert!(
            crate::audio_convert::probe(exe, Path::new(&audio))
                .unwrap()
                .duration
                > 1.9
        );
        assert_eq!(fs::read(source).unwrap(), original);
    }

    #[test]
    fn workflow_rejects_bad_targets_and_invalid_settings() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("Photo.png");
        image::RgbaImage::new(64, 32).save(&source).unwrap();
        let export = json!({"kind":"export", "folder":dir.path(), "name":"Web"});
        let plan = |actions| {
            let steps: Vec<Step> = serde_json::from_value(actions).unwrap();
            targets(&[source.clone()], &steps)
        };
        for prefix in ["../", "C:", "\\", "test/", "x?"] {
            assert!(plan(json!([{"kind":"rename", "prefix":prefix, "suffix":"", "slug":false, "caseMode":"original"}, export])).is_err());
        }
        assert!(plan(json!([{"kind":"export","folder":"relative","name":"Bad"}])).is_err());
        assert!(plan(json!([{"kind":"export","folder":source,"name":"Bad"}])).is_err());
        assert!(plan(json!([{"kind":"fit","width":0,"height":4},export])).is_err());
        assert!(plan(
            json!([{"kind":"convert","quality":101,"format":"webp","targetBytes":null},export])
        )
        .is_err());
        let target = plan(json!([export])).unwrap().remove(0);
        assert_eq!(target.target, dir.path().join("Photo (2).png"));
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn workflow_binds_font_and_checks_live_target_on_export() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("mark.png");
        image::RgbaImage::new(32, 32).save(&source).unwrap();
        let steps: Vec<Step> = serde_json::from_value(json!([
            {"kind":"watermark","options":{"mark":{"kind":"text","font":"Example","text":"Mark","color":[0,0,0]},
                "marginX":0,"marginY":0,"anchor":"center","opacity":100,"scale":20}},
            {"kind":"export","folder":dir.path(),"name":"Watermarked"}
        ])).unwrap();
        assert!(
            targets(std::slice::from_ref(&source), &steps).is_err(),
            "Text workflow needs a pinned font digest."
        );
        let export = &steps[1..];
        let mut target = targets(std::slice::from_ref(&source), export)
            .unwrap()
            .remove(0);
        let mut stage = Stage::new(&source).unwrap();
        let job = Job::test("workflow-live-root");
        target.root = dir.path().join("other");
        assert!(stage.apply(&export[0], &target, None, &job).is_err());
        assert!(!target.target.exists());
    }

    #[test]
    fn workflow_cancel_releases_private_intermediate() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("photo.png");
        image::RgbaImage::new(32, 32).save(&source).unwrap();
        let steps: Vec<Step> = serde_json::from_value(json!([
            {"kind":"crop","width":16,"height":8},
            {"kind":"resize","width":10,"height":10},
            {"kind":"export","folder":dir.path(),"name":"Resized"}
        ]))
        .unwrap();
        let target = targets(std::slice::from_ref(&source), &steps)
            .unwrap()
            .remove(0);
        let id = "q-workflow-cancel";
        tauri::async_runtime::block_on(async {
            let stamps = queue::queue_sources(vec![source.to_string_lossy().into_owned()])
                .await
                .unwrap();
            queue::queue_begin(
                id.into(),
                stamps.into_iter().collect::<Result<Vec<_>>>().unwrap(),
            )
            .await
            .unwrap();
        });
        let job = Job::test(id);
        let scratch = {
            let slot = queue::workflow(id, &source).unwrap();
            let mut state = slot.lock().unwrap();
            let stage = state.insert(Stage::new(&source).unwrap());
            for step in &steps[..2] {
                stage.apply(step, &target, None, &job).unwrap();
            }
            queue::cancel(id);
            assert!(stage.apply(&steps[2], &target, None, &job).is_err());
            stage.file.as_ref().unwrap().path().to_owned()
        };
        assert!(scratch.is_file());
        queue::queue_end(id.into());
        assert!(!scratch.exists());
        assert!(!target.target.exists());
    }

    #[test]
    fn workflow_runs_real_steps_and_protects_the_source() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("My Photo.png");
        image::RgbaImage::from_pixel(64, 32, image::Rgba([10, 40, 60, 255]))
            .save(&source)
            .unwrap();
        let original = std::fs::read(&source).unwrap();
        let steps: Vec<Step> = serde_json::from_value(json!([
            {"kind":"fit","width":32,"height":32},
            {"kind":"metadata","allowReencode":false},
            {"kind":"rename","slug":true,"prefix":"","suffix":"-new","caseMode":"original"},
            {"kind":"convert","format":"webp","quality":82,"targetBytes":204800},
            {"kind":"export","folder":dir.path(),"name":"Website"}
        ]))
        .unwrap();
        let target = targets(&[source.clone()], &steps).unwrap().remove(0);
        assert_eq!(target.target, dir.path().join("my-photo-new.webp"));
        let job = Job::test("workflow-real");
        let mut stage = Stage::new(&source).unwrap();
        let mut invalid = target.clone();
        invalid.target = dir.path().join("evil.exe");
        for step in &steps[..4] {
            stage.apply(step, &target, None, &job).unwrap();
        }
        assert!(stage.apply(&steps[4], &invalid, None, &job).is_err());
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
        let result = stage.apply(&steps[4], &target, None, &job).unwrap();
        assert_eq!(
            image::image_dimensions(result.output.unwrap()).unwrap(),
            (32, 16)
        );
        assert_eq!(std::fs::read(&source).unwrap(), original);
    }
}
