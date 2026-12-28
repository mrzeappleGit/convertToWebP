import { describe, expect, it, vi } from "vitest";
import { compatible, searchTools, tools, type ToolId } from "../workspace/catalog";

describe("tool catalog", () => {
  it("groups the tools by task", () => {
    expect(tools.map(({ id, name, category }) => [id, name, category])).toEqual([
      ["converter", "Image Converter", "Images"],
      ["crop", "Image Crop", "Images"],
      ["favicon", "Favicon Generator", "Images"],
      ["compare", "Image Comparison", "Images"],
      ["background", "Background Remover", "Images"],
      ["screenshot", "Screenshot Editor", "Images"],
      ["social", "Social Media Resizer", "Images"],
      ["watermark", "Watermark Studio", "Images"],
      ["video", "Video Converter", "Video"],
      ["vcompress", "Video Compressor", "Video"],
      ["thumbnail", "Thumbnail Generator", "Video"],
      ["gif", "Video to GIF", "Video"],
      ["audio", "Audio Extractor", "Video"],
      ["trim", "Video Trimmer", "Video"],
      ["captions", "Automatic Captions", "Video"],
      ["audioconvert", "Audio Converter", "Audio"],
      ["svg", "Image Mapping", "Design"],
      ["svgopt", "SVG Optimizer", "Design"],
      ["palette", "Color Palette Extractor", "Design"],
      ["picker", "Screen Color Picker", "Design"],
      ["gradient", "CSS Gradient Generator", "Design"],
      ["contrast", "Contrast Checker", "Design"],
      ["renamer", "File Renamer", "Files & PDFs"],
      ["pdf", "PDF to Image", "Files & PDFs"],
      ["pdfkit", "PDF Toolkit", "Files & PDFs"],
      ["metadata", "Metadata Inspector", "Files & PDFs"],
      ["comments", "Word Comment Remover", "Files & PDFs"],
      ["zip", "Zip Editor", "Files & PDFs"],
      ["text", "Text Formatter", "Text"],
      ["json", "JSON Formatter", "Developer"],
      ["code", "Code Formatter", "Developer"],
      ["diff", "Diff Checker", "Developer"],
      ["base64", "Base64 Encoder", "Developer"],
      ["qr", "QR Code Generator", "Developer"],
    ]);
  });
});

describe("compatible", () => {
  it.each([
    { extensions: ["JPG", "jpeg", "png", "gif", "bmp", "tif", "TIFF", "WebP"], ids: ["background", "base64", "compare", "converter", "crop", "favicon", "metadata", "palette", "picker", "renamer", "screenshot", "social", "svg", "watermark"] },
    { extensions: ["ico", "AVIF"], ids: ["converter", "renamer"] },
    { extensions: ["mp4", "WebM", "avi", "mkv", "mov", "flv", "wmv"], ids: ["audio", "captions", "gif", "metadata", "renamer", "thumbnail", "trim", "vcompress", "video"] },
    { extensions: ["MP3", "wav", "aac", "m4a", "flac", "ogg"], ids: ["audioconvert", "captions", "metadata", "renamer"] },
    { extensions: ["opus", "wma"], ids: ["captions", "metadata", "renamer"] },
    { extensions: ["PDF"], ids: ["pdf", "pdfkit", "renamer"] },
    { extensions: ["DOCX"], ids: ["comments", "renamer"] },
    { extensions: ["JSON"], ids: ["diff", "json", "renamer"] },
    { extensions: ["html", "htm", "CSS", "js", "mjs", "cjs", "SQL"], ids: ["code", "diff", "renamer"] },
    { extensions: ["txt", "md", "markdown", "CSV", "ts", "tsx", "jsx", "py", "rs"], ids: ["diff", "renamer"] },
    { extensions: ["SVG"], ids: ["renamer", "svgopt"] },
    { extensions: ["ZIP"], ids: ["renamer", "zip"] },
    { extensions: ["rar", "hex"], ids: ["renamer"] },
  ])("routes $extensions by final extension", ({ extensions, ids }) => {
    for (const ext of extensions) {
      const path = `C:\\Files\\asset.v1.${ext}`;
      expect(compatible({ path, kind: "file", hasImages: false }).map(t => t.id).sort()).toEqual(ids);
    }
  });

  it("handles files with no extension", () => {
    expect(compatible({ path: "/data.png/jpg", kind: "file", hasImages: false }).map(t => t.id)).toEqual(["renamer"]);
  });

  it.each([
    { hasImages: true, ids: ["converter", "renamer"] },
    { hasImages: false, ids: ["renamer"] },
  ])("uses only top-level image eligibility for folders ($hasImages)", ({ hasImages, ids }) => {
    expect(compatible({ path: "folder.mp4", kind: "folder", hasImages }).map(t => t.id).sort()).toEqual(ids);
  });

  it("excludes the sender", () => {
    expect(compatible({ path: "A.PNG", kind: "file", hasImages: false }, "crop").map(t => t.id).sort())
      .toEqual(["background", "base64", "compare", "converter", "favicon", "metadata", "palette", "picker", "renamer", "screenshot", "social", "svg", "watermark"]);
  });
});

describe("searchTools", () => {
  it("requires every word", () => {
    expect(searchTools("RESIZE webp", []).map(t => t.id)).toEqual(["converter", "social"]);
    expect(searchTools("story padding", []).map(t => t.id)).toEqual(["social"]);
    expect(searchTools("batch logo", []).map(t => t.id)).toEqual(["watermark"]);
  });

  it("matches task synonyms", () => {
    expect(searchTools("website ico", [])[0].id).toBe("favicon");
    expect(searchTools("swatch hex", []).map(t => t.id)).toEqual(["palette"]);
    expect(searchTools("radial color stops", []).map(t => t.id)).toEqual(["gradient"]);
    expect(searchTools("a11y wcag", []).map(t => t.id)).toEqual(["contrast"]);
    expect(searchTools("eyedropper colour", []).map(t => t.id)).toEqual(["picker"]);
    expect(searchTools("developer pretty print", []).map(t => t.id)).toEqual(["json"]);
    expect(searchTools("minify javascript", []).map(t => t.id)).toEqual(["code"]);
    expect(searchTools("compare markdown", []).map(t => t.id)).toEqual(["diff"]);
    expect(searchTools("compare webp", []).map(t => t.id)).toEqual(["compare"]);
    expect(searchTools("cutout mask", []).map(t => t.id)).toEqual(["background"]);
    expect(searchTools("redact screenshot", []).map(t => t.id)).toEqual(["screenshot"]);
    expect(searchTools("minify vector", []).map(t => t.id)).toEqual(["svgopt"]);
    expect(searchTools("remove EXIF GPS", []).map(t => t.id)).toEqual(["metadata"]);
    expect(searchTools("remove word comments", []).map(t => t.id)).toEqual(["comments"]);
    expect(searchTools("update press photos", []).map(t => t.id)).toEqual(["zip"]);
    expect(searchTools("split merge pdf", []).map(t => t.id)).toEqual(["pdfkit"]);
    expect(searchTools("developer data URL", []).map(t => t.id)).toEqual(["base64"]);
    expect(searchTools("developer barcode", []).map(t => t.id)).toEqual(["qr"]);
    expect(searchTools("shrink mp4", [])[0].id).toBe("vcompress");
    expect(searchTools("snapshot mkv", []).map(t => t.id)).toEqual(["thumbnail"]);
    expect(searchTools("split join mov", []).map(t => t.id)).toEqual(["trim"]);
    expect(searchTools("subtitle srt wav", []).map(t => t.id)).toEqual(["captions"]);
    expect(searchTools("animated loop mov", []).map(t => t.id)).toEqual(["gif"]);
    expect(searchTools("sound mp3", []).map(t => t.id)).toEqual(["audio"]);
    expect(searchTools("batch vorbis m4a", []).map(t => t.id)).toEqual(["audioconvert"]);
  });

  it("combines words across category, purpose and formats", () => {
    expect(searchTools("  DESIGN\tdraw   jpg ", []).map(t => t.id)).toEqual(["svg"]);
  });

  it("shows favorites in saved order before the alphabetical remainder for a blank query", () => {
    expect(searchTools("   ", ["text", "crop"]).map(t => t.id))
      .toEqual(["text", "crop", "audioconvert", "audio", "captions", "background", "base64", "code", "palette", "contrast", "gradient", "diff", "favicon", "renamer", "compare", "converter", "svg", "json", "metadata", "pdf", "pdfkit", "qr", "picker", "screenshot", "social", "svgopt", "thumbnail", "vcompress", "video", "gif", "trim", "watermark", "comments", "zip"]);
  });

  it("ranks exact names, prefixes and other matches alphabetically within each group", () => {
    const names = ["Z Crop", "Crop Plus", "A Crop", "Crop", "Crop Image"];
    const entries = names.map((name, index) => ({ ...tools[index], name }));
    expect(searchTools("crOp", [entries[0].id], entries).map(t => t.name))
      .toEqual(["Crop", "Crop Image", "Crop Plus", "A Crop", "Z Crop"]);
  });

  it("searches all 50 tools without loading any components", () => {
    const load = vi.fn();
    const entries = Array.from({ length: 50 }, (_, i) => ({
      ...tools[0], id: `tool-${i}` as ToolId, name: `Tool ${i + 1}`, load,
    }));
    expect(searchTools("", [], entries)).toHaveLength(50);
    expect(searchTools("Tool 50", [], entries)).toEqual([entries[49]]);
    expect(load).not.toHaveBeenCalled();
  });
});
