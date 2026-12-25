use serde::{Deserialize, Serialize};
use tintenfisch::edit::{
    BulkTextEdit, BulkTextTarget, EditPlan, FontPick, NewParagraph, ParagraphEdit, StyleChange, TextAnchor,
    TextMatchMode, TextMatchOptions, TextMatchTarget, TextReplaceMode, TextStyle,
};
use tintenfisch::fonts::{FallbackFace, FallbackFamily};
use tintenfisch::geometry::Rect;
use tintenfisch::pages::PageId;
use tintenfisch::store::Reverted;
use tintenfisch::syntax::Name;
use tintenfisch::text::TextBox;
use wasm_bindgen::prelude::*;

use crate::engine::{Draft, Engine, page_id};
use crate::replies::{
    ChangeReply, ClusterStyleReply, HighlightReply, ParagraphReply, PreviewReply, fail, rect_reply, reply,
};

#[derive(Deserialize)]
struct DraftRequest {
    clusters: Vec<String>,
    caret: usize,
    dx: f64,
    dy: f64,
    width: Option<f64>,
    #[serde(default)]
    styles: Vec<StyleRequest>,
    selection: Option<[usize; 2]>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum FontRequest {
    Document { name: String },
    Bundled { family: String },
    Catalog { key: String },
}

#[derive(Deserialize)]
struct StyleRequest {
    start: usize,
    end: usize,
    font: Option<FontRequest>,
    bold: Option<bool>,
    italic: Option<bool>,
    size: Option<f64>,
    color: Option<[f64; 3]>,
}

impl From<StyleRequest> for StyleChange {
    fn from(request: StyleRequest) -> StyleChange {
        let font = request.font.map(|font| match font {
            FontRequest::Document { name } => FontPick::Document(Name::from(name.as_str())),
            FontRequest::Bundled { family } => FontPick::Bundled(family_of(&family)),
            FontRequest::Catalog { key } => FontPick::Catalog(key),
        });
        let style =
            TextStyle { font, bold: request.bold, italic: request.italic, size: request.size, color: request.color };
        StyleChange { start: request.start, end: request.end, style }
    }
}

#[derive(Deserialize)]
struct NewTextRequest {
    x: f64,
    y: f64,
    text: String,
    caret: usize,
    selection: Option<[usize; 2]>,
    family: String,
    #[serde(default)]
    catalog: Option<String>,
    bold: bool,
    italic: bool,
    size: f64,
    color: [f64; 3],
}

fn family_of(name: &str) -> FallbackFamily {
    match name {
        "serif" => FallbackFamily::Serif,
        "mono" => FallbackFamily::Mono,
        _ => FallbackFamily::Sans,
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TextMatchOptionsRequest {
    #[serde(default)]
    margin_pt: Option<f64>,
    #[serde(default)]
    include_rules: bool,
    #[serde(default)]
    include_images: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TextMatchTargetRequest {
    page_id: String,
    lines: Vec<usize>,
    #[serde(default)]
    include_rules: bool,
    #[serde(default)]
    include_images: bool,
    #[serde(default)]
    band_height: Option<f64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TextMatchReply {
    page_id: String,
    lines: Vec<usize>,
    frame: HighlightReply,
    text: String,
    rule_count: usize,
    image_count: usize,
    band_height: Option<f64>,
}

fn match_mode_of(name: &str) -> Result<TextMatchMode, JsError> {
    match name {
        "exact" => Ok(TextMatchMode::Exact),
        "pattern" => Ok(TextMatchMode::Pattern),
        "footerBand" => Ok(TextMatchMode::FooterBand),
        other => Err(JsError::new(&format!("unknown text match mode: {other}"))),
    }
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum TextReplaceModeRequest {
    Full { to: String },
    Substring { find: String, to: String, #[serde(default)] case_sensitive: bool },
    Pattern { template: String },
    ExactPerTarget,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TextReplaceRequest {
    mode: TextReplaceModeRequest,
    #[serde(default)]
    anchor: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BulkTextTargetRequest {
    page_id: String,
    lines: Vec<usize>,
    #[serde(default)]
    replacement_text: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TextStyleRequest {
    #[serde(default)]
    font: Option<FontRequest>,
    #[serde(default)]
    bold: Option<bool>,
    #[serde(default)]
    italic: Option<bool>,
    #[serde(default)]
    size: Option<f64>,
    #[serde(default)]
    color: Option<[f64; 3]>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BulkTextEditRequest {
    targets: Vec<BulkTextTargetRequest>,
    #[serde(default)]
    replace: Option<TextReplaceRequest>,
    #[serde(default)]
    style: Option<TextStyleRequest>,
    #[serde(default)]
    offset: Option<[f64; 2]>,
    #[serde(default)]
    width: Option<f64>,
}

fn anchor_of(name: Option<&str>) -> TextAnchor {
    match name {
        Some("auto") => TextAnchor::Auto,
        Some("center") => TextAnchor::Center,
        Some("right") => TextAnchor::Right,
        _ => TextAnchor::Left,
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PageFontReply {
    name: String,
    font: Option<String>,
    base_font: String,
    embedded: bool,
    family: &'static str,
    bold: bool,
    italic: bool,
    weight: Option<u16>,
}

#[wasm_bindgen]
impl Engine {
    #[wasm_bindgen(js_name = paragraphText)]
    pub fn paragraph_text(&self, page: &str, line: usize) -> Result<JsValue, JsError> {
        let text = self.document()?.paragraph_text(page_id(page)?, line, &self.library).map_err(fail)?;
        let start = text.line_starts.get(line - text.line).copied().unwrap_or(0);
        let styles = text
            .styles
            .into_iter()
            .map(|style| ClusterStyleReply {
                resource: style.resource.map(|name| String::from_utf8_lossy(name.as_bytes()).into_owned()),
                font: style.font,
                size: style.size,
                bold: style.bold,
                italic: style.italic,
                color: style.color,
            })
            .collect();
        reply(&ParagraphReply { line: text.line, clusters: text.clusters, start, styles })
    }

    #[wasm_bindgen(js_name = pageFonts)]
    pub fn page_fonts(&self, page: &str) -> Result<JsValue, JsError> {
        let fonts = self.document()?.view(&self.library).fonts(page_id(page)?).map_err(fail)?;
        let replies: Vec<PageFontReply> = fonts
            .into_iter()
            .map(|font| PageFontReply {
                name: String::from_utf8_lossy(font.name.as_bytes()).into_owned(),
                font: font.family,
                base_font: font.base_font,
                embedded: font.embedded,
                family: match font.face.family {
                    FallbackFamily::Sans => "sans",
                    FallbackFamily::Serif => "serif",
                    FallbackFamily::Mono => "mono",
                },
                bold: font.face.bold,
                italic: font.face.italic,
                weight: font.weight,
            })
            .collect();
        reply(&replies)
    }

    #[wasm_bindgen(js_name = hitDraft)]
    pub fn hit_draft(&mut self, page: &str, x: f64, y: f64) -> Result<JsValue, JsError> {
        let page = page_id(page)?;
        let Some(draft) = self.draft.take() else { return reply(&None::<usize>) };
        let library = &self.library;
        let document = self.document.as_mut().ok_or_else(|| JsError::new("no document is open"))?;
        let offset = if draft.page == page {
            document.preview(&draft.plan, library, |view| {
                Ok::<_, tintenfisch::error::Error>(draft.plan.offset_at(&*view.text_layout(page)?, x, y))
            })
        } else {
            Ok(Ok(None))
        };
        self.draft = Some(draft);
        reply(&offset.and_then(|found| found).map_err(fail)?)
    }

    #[wasm_bindgen(js_name = registerFontReplacement)]
    pub fn register_font_replacement(&mut self, key: &str, bytes: Vec<u8>) {
        self.library.register_replacement(key, bytes);
    }

    #[wasm_bindgen(js_name = previewEdit)]
    pub fn preview_edit(&mut self, page: &str, line: usize, draft: JsValue) -> Result<JsValue, JsError> {
        let draft: DraftRequest =
            serde_wasm_bindgen::from_value(draft).map_err(|error| JsError::new(&error.to_string()))?;
        let offset = draft.caret;
        let selection = draft.selection;
        let styles = draft.styles.into_iter().map(StyleChange::from).collect();
        let mut edit = ParagraphEdit::clustered(page_id(page)?, line, draft.clusters)
            .moved_by(draft.dx, draft.dy)
            .with_styles(styles);
        if let Some(width) = draft.width {
            edit = edit.with_width(width);
        }
        let library = &self.library;
        let document = self.document.as_mut().ok_or_else(|| JsError::new("no document is open"))?;
        let plan = document.plan_edit(&edit, library).map_err(fail)?;
        self.show_draft(edit.page, plan, offset, selection)
    }

    #[wasm_bindgen(js_name = previewNewText)]
    pub fn preview_new_text(&mut self, page: &str, request: JsValue) -> Result<JsValue, JsError> {
        let request: NewTextRequest = serde_wasm_bindgen::from_value(request)?;
        let face = FallbackFace { family: family_of(&request.family), bold: request.bold, italic: request.italic };
        let new = NewParagraph {
            page: page_id(page)?,
            at: (request.x, request.y),
            face,
            catalog: request.catalog,
            size: request.size,
            color: request.color,
            text: request.text,
        };
        let plan = self.document()?.plan_new_text(&new, &self.library).map_err(fail)?;
        self.show_draft(new.page, plan, request.caret, request.selection)
    }

    #[wasm_bindgen(js_name = cancelEdit)]
    pub fn cancel_edit(&mut self) {
        self.draft = None;
        self.bulk_draft = None;
    }

    #[wasm_bindgen(js_name = previewBulkText)]
    pub fn preview_bulk_text(&mut self, request: JsValue) -> Result<JsValue, JsError> {
        let req: BulkTextEditRequest = serde_wasm_bindgen::from_value(request)?;
        let edit = build_bulk_text_edit(req)?;
        let library = &self.library;
        let document = self.document.as_ref().ok_or_else(|| JsError::new("no document is open"))?;
        let plan = document.plan_bulk_text(&edit, library).map_err(fail)?;
        let dirty_pages: Vec<String> = plan.dirty_pages().iter().map(|id| id.to_string()).collect();
        self.bulk_draft = if plan.is_empty() { None } else { Some(plan) };
        reply(&ChangeReply { dirty_pages, ui_state: None })
    }

    #[wasm_bindgen(js_name = clearBulkPreview)]
    pub fn clear_bulk_preview(&mut self) -> Result<JsValue, JsError> {
        let dirty_pages = self
            .bulk_draft
            .take()
            .map(|plan| plan.dirty_pages().iter().map(|id| id.to_string()).collect())
            .unwrap_or_default();
        reply(&ChangeReply { dirty_pages, ui_state: None })
    }

    #[wasm_bindgen(js_name = commitEdit)]
    pub fn commit_edit(&mut self, ui_state: &str) -> Result<JsValue, JsError> {
        let Some(draft) = self.draft.take() else { return reply(&ChangeReply::default()) };
        self.document_mut()?.apply(&draft.plan, ui_state).map_err(fail)?;
        reply(&ChangeReply { dirty_pages: vec![draft.page.to_string()], ui_state: None })
    }

    #[wasm_bindgen(js_name = matchingText)]
    pub fn matching_text(
        &self,
        page: &str,
        line: usize,
        mode: &str,
        options: JsValue,
    ) -> Result<JsValue, JsError> {
        let mode = match_mode_of(mode)?;
        let options: TextMatchOptionsRequest = serde_wasm_bindgen::from_value(options)?;
        let matches = self
            .document()?
            .matching_text(
                page_id(page)?,
                line,
                mode,
                TextMatchOptions {
                    margin_pt: options.margin_pt,
                    include_rules: options.include_rules,
                    include_images: options.include_images,
                },
                &self.library,
            )
            .map_err(fail)?;
        let replies: Vec<TextMatchReply> = matches
            .into_iter()
            .map(|found| TextMatchReply {
                page_id: found.page.to_string(),
                lines: found.lines,
                frame: rect_reply(&found.frame),
                text: found.text,
                rule_count: found.rule_count,
                image_count: found.image_count,
                band_height: found.band_height,
            })
            .collect();
        reply(&replies)
    }

    #[wasm_bindgen(js_name = deleteTextMatches)]
    pub fn delete_text_matches(&mut self, targets: JsValue) -> Result<JsValue, JsError> {
        self.draft = None;
        let requests: Vec<TextMatchTargetRequest> = serde_wasm_bindgen::from_value(targets)?;
        let targets: Vec<TextMatchTarget> = requests
            .into_iter()
            .map(|request| {
                Ok(TextMatchTarget {
                    page: page_id(&request.page_id)?,
                    lines: request.lines,
                    include_rules: request.include_rules,
                    include_images: request.include_images,
                    band_height: request.band_height,
                })
            })
            .collect::<Result<Vec<_>, JsError>>()?;
        let library = &self.library;
        let document = self.document.as_mut().ok_or_else(|| JsError::new("no document is open"))?;
        let dirty_pages = document
            .delete_text_matches(&targets, library)
            .map_err(fail)?
            .into_iter()
            .map(|id| id.to_string())
            .collect();
        reply(&ChangeReply { dirty_pages, ui_state: None })
    }

    #[wasm_bindgen(js_name = paragraphInfo)]
    pub fn paragraph_info(&self, page: &str, line: usize) -> Result<JsValue, JsError> {
        let found = self.document()?.paragraph_info(page_id(page)?, line, &self.library).map_err(fail)?;
        reply(&TextMatchReply {
            page_id: found.page.to_string(),
            lines: found.lines,
            frame: rect_reply(&found.frame),
            text: found.text,
            rule_count: found.rule_count,
            image_count: found.image_count,
            band_height: found.band_height,
        })
    }

    #[wasm_bindgen(js_name = textParagraphs)]
    pub fn text_paragraphs(&self, page: &str) -> Result<JsValue, JsError> {
        let found = self.document()?.page_paragraphs(page_id(page)?, &self.library).map_err(fail)?;
        let replies: Vec<TextMatchReply> = found
            .into_iter()
            .map(|entry| TextMatchReply {
                page_id: entry.page.to_string(),
                lines: entry.lines,
                frame: rect_reply(&entry.frame),
                text: entry.text,
                rule_count: entry.rule_count,
                image_count: entry.image_count,
                band_height: entry.band_height,
            })
            .collect();
        reply(&replies)
    }

    #[wasm_bindgen(js_name = editTextMatches)]
    pub fn edit_text_matches(&mut self, request: JsValue) -> Result<JsValue, JsError> {
        self.draft = None;
        let previous_dirty: Vec<String> = self
            .bulk_draft
            .take()
            .map(|plan| plan.dirty_pages().iter().map(|id| id.to_string()).collect())
            .unwrap_or_default();
        let req: BulkTextEditRequest = serde_wasm_bindgen::from_value(request)?;
        let edit = build_bulk_text_edit(req)?;
        let library = &self.library;
        let document = self.document.as_mut().ok_or_else(|| JsError::new("no document is open"))?;
        let mut dirty_pages: Vec<String> = document
            .edit_text_matches(&edit, library)
            .map_err(fail)?
            .into_iter()
            .map(|id| id.to_string())
            .collect();
        for page in previous_dirty {
            if !dirty_pages.contains(&page) {
                dirty_pages.push(page);
            }
        }
        reply(&ChangeReply { dirty_pages, ui_state: None })
    }

    pub fn undo(&mut self) -> Result<JsValue, JsError> {
        self.draft = None;
        self.bulk_draft = None;
        let reverted = self.document_mut()?.undo();
        self.change_reply(reverted)
    }

    pub fn redo(&mut self) -> Result<JsValue, JsError> {
        self.draft = None;
        self.bulk_draft = None;
        let reverted = self.document_mut()?.redo();
        self.change_reply(reverted)
    }
}

fn build_bulk_text_edit(req: BulkTextEditRequest) -> Result<BulkTextEdit, JsError> {
    let targets: Vec<BulkTextTarget> = req
        .targets
        .into_iter()
        .map(|target| {
            Ok(BulkTextTarget {
                page: page_id(&target.page_id)?,
                lines: target.lines,
                replacement_text: target.replacement_text,
            })
        })
        .collect::<Result<Vec<_>, JsError>>()?;
    let replace = req.replace.map(|r| {
        let mode = match r.mode {
            TextReplaceModeRequest::Full { to } => TextReplaceMode::Full { to },
            TextReplaceModeRequest::Substring { find, to, case_sensitive } => {
                TextReplaceMode::Substring { find, to, case_sensitive }
            }
            TextReplaceModeRequest::Pattern { template } => TextReplaceMode::Pattern { template },
            TextReplaceModeRequest::ExactPerTarget => TextReplaceMode::ExactPerTarget,
        };
        (mode, anchor_of(r.anchor.as_deref()))
    });
    let style = req.style.map(|s| TextStyle {
        font: s.font.map(|font| match font {
            FontRequest::Document { name } => FontPick::Document(Name::from(name.as_str())),
            FontRequest::Bundled { family } => FontPick::Bundled(family_of(&family)),
            FontRequest::Catalog { key } => FontPick::Catalog(key),
        }),
        bold: s.bold,
        italic: s.italic,
        size: s.size,
        color: s.color,
    });
    Ok(BulkTextEdit {
        targets,
        replace,
        style,
        offset: req.offset.map(|[dx, dy]| (dx, dy)),
        width: req.width,
    })
}

impl Engine {
    fn show_draft(
        &mut self,
        page: PageId,
        plan: EditPlan,
        offset: usize,
        selection: Option<[usize; 2]>,
    ) -> Result<JsValue, JsError> {
        let library = &self.library;
        let document = self.document.as_mut().ok_or_else(|| JsError::new("no document is open"))?;
        let (caret, selected) = document
            .preview(&plan, library, |view| {
                let layout = view.text_layout(page)?;
                let selected =
                    selection.map(|[from, to]| plan.selection(&layout, from.min(to), from.max(to))).unwrap_or_default();
                Ok((plan.caret(&layout, offset), selected))
            })
            .and_then(|found| found)
            .map_err(fail)?;
        let frame = rect_reply(&plan.frame());
        self.draft = Some(Draft { page, plan });
        reply(&PreviewReply {
            caret: caret.map(|caret| {
                rect_reply(&TextBox { rect: Rect::new(caret.x, caret.top, caret.x, caret.bottom), angle: caret.angle })
            }),
            frame,
            selection: selected.iter().map(rect_reply).collect(),
        })
    }

    fn change_reply(&self, reverted: Option<Reverted>) -> Result<JsValue, JsError> {
        let Some(reverted) = reverted else { return reply(&ChangeReply::default()) };
        let pages = self.document()?.pages_touching(&reverted.touched, &self.library).map_err(fail)?;
        reply(&ChangeReply {
            dirty_pages: pages.iter().map(ToString::to_string).collect(),
            ui_state: Some(reverted.ui_state),
        })
    }
}
