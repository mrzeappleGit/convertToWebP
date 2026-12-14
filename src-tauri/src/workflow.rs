//! Native operations only see pinned inputs, a private intermediate and the
//! approved destination. No editable graph or user-supplied scratch path crosses IPC.
use crate::{
    background,
    jobs::Job,
    metadata, queue,
    variants::Variant,
    watermark::{Mark, WatermarkOptions},
};
use image::{DynamicImage, ImageFormat};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use tauri::{async_runtime::spawn_blocking, AppHandle};
use tempfile::NamedTempFile;

type Result<T> = std::result::Result<T, String>;
const PHOTOS: &[&str] = &["jpg", "jpeg", "png", "gif", "bmp", "tif", "tiff", "webp"];
fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn extension(path: &Path) -> String {
    path.extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
}

#[tauri::command]
pub(crate) async fn workflow_files(
    app: AppHandle,
    folder: Option<PathBuf>,
) -> Result<Vec<PathBuf>> {
    use tauri_plugin_dialog::DialogExt;
    if let Some(dir) = folder {
        return spawn_blocking(move || {
            if !dir.is_absolute() {
                return Err("Choose a local folder.".into());
            }
            let mut items = Vec::new();
            for entry in fs::read_dir(dir).map_err(error)? {
                let entry = entry.map_err(error)?;
                if !entry.file_type().map_err(error)?.is_file() {
                    continue;
                }
                let ext = extension(&entry.path());
                if ext == "svg" || PHOTOS.contains(&ext.as_str()) {
                    items.push(entry.path());
                    if items.len() > 500 {
                        return Err("Split this folder into selections of up to 500 files.".into());
                    }
                }
            }
            items.sort();
            if items.is_empty() {
                return Err("No supported images or SVGs in this folder.".into());
            }
            Ok(items)
        })
        .await
        .map_err(error)?;
    }
    let types = [PHOTOS, &["svg"]].concat();
    Ok(app
        .dialog()
        .file()
        .set_title("Choose workflow files")
        .add_filter("Images and SVG", &types)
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
    // Pure validation and filename calculation shared by preview and execution.
    fn output_name(&self, name: &Path) -> Result<PathBuf> {
        let ext = extension(name);
        let mut output = name.to_owned();
        if !matches!(
            self,
            Self::Svgopt { .. } | Self::Rename { .. } | Self::Export { .. }
        ) && !PHOTOS.contains(&ext.as_str())
        {
            return Err(format!(
                "Expected a raster photo before this operation. Received {ext}."
            ));
        }
        match self {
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

fn targets(paths: &[PathBuf], steps: &[Step]) -> Result<Vec<Target>> {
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
    let mut reserved = HashSet::new();
    paths
        .iter()
        .map(|source| {
            let mut name = Stage::new(source)?.name;
            for step in steps {
                name = step.output_name(&name)?;
            }
            for number in 1..=100_000 {
                let target = folder.join(numbered(&name, number)?);
                let key = target.to_string_lossy().to_lowercase();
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
                });
            }
            Err("Too many name collisions.".into())
        })
        .collect()
}

#[tauri::command]
pub(crate) async fn workflow_targets(paths: Vec<PathBuf>, steps: Vec<Step>) -> Result<Vec<Target>> {
    spawn_blocking(move || targets(&paths, &steps))
        .await
        .map_err(error)?
}

#[derive(Default, Serialize)]
pub(crate) struct ResultInfo {
    output: Option<String>,
    retained: Vec<String>,
    removed: Vec<String>,
}

pub(crate) struct Stage {
    source: PathBuf,
    name: PathBuf,
    file: Option<NamedTempFile>,
}

impl Stage {
    fn new(source: &Path) -> Result<Self> {
        let ext = extension(source);
        if !source.is_absolute()
            || !source.is_file()
            || !(ext == "svg" || PHOTOS.contains(&ext.as_str()))
        {
            return Err(format!(
                "Choose a supported photo or SVG. Check {}.",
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

    fn apply(
        &mut self,
        step: &Step,
        target: &Target,
        svg: Option<String>,
        job: &Job,
    ) -> Result<ResultInfo> {
        job.check_sources()?;
        let name = step.output_name(&self.name)?;
        let path = self
            .file
            .as_ref()
            .map_or(self.source.as_path(), |f| f.path());
        let mut info = ResultInfo::default();
        let stage = match step {
            Step::Export { folder, .. } => {
                let expected = folder.join(numbered(&name, target.number)?);
                if target.number == 0
                    || target.number > 100_000
                    || expected != target.target
                    || root(folder)? != target.root
                {
                    return Err("Destination changed. Preview the workflow again.".into());
                }
                let mut file = NamedTempFile::new_in(folder).map_err(error)?;
                let mut reader = fs::File::open(path).map_err(error)?;
                std::io::copy(&mut reader, &mut file).map_err(error)?;
                if root(folder)? != target.root {
                    return Err("Destination changed. Preview again.".into());
                }
                info.output = Some(job.publish(file, &expected)?);
                return Ok(info);
            }
            Step::Rename { .. } => {
                self.name = name;
                return Ok(info);
            }
            Step::Metadata { allow_reencode } => {
                let (file, retained, removed) = metadata::clean_stage(
                    path,
                    &std::env::temp_dir().join(&name),
                    *allow_reencode,
                )?;
                info.retained = retained;
                info.removed = removed;
                file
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
        self.file = Some(stage);
        self.name = name;
        Ok(info)
    }
}

#[tauri::command]
pub(crate) async fn workflow_step(
    app: AppHandle,
    job: String,
    path: PathBuf,
    step: Step,
    target: Target,
    svg: Option<String>,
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
        let mut stage = slot.lock().map_err(|_| "Workflow step interrupted.")?;
        if stage.is_none() {
            *stage = Some(Stage::new(&path)?);
        }
        let stage = stage.as_mut().unwrap();
        if stage.source != path {
            return Err("Workflow input changed.".into());
        }
        stage.apply(&step, &target, svg, &task)
    })
    .await
    .map_err(error)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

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
