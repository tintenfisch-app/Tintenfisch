use serde::{Deserialize, Serialize};
use tintenfisch::document::{ImageMatch, MixedObjectSelection, ObjectMatchOptions};
use tintenfisch::edit::{TextMatchMode, TextMatchTarget};
use tintenfisch::page_vectors::{VectorMatchScope, VectorMatchStrictness};
use tintenfisch::pages::PageId;
use wasm_bindgen::prelude::*;

use crate::engine::{Engine, page_id};
use crate::replies::{ChangeReply, HighlightReply, fail, frame_reply, reply};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImageTargetRequest {
    page_id: String,
    index: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TextTargetRequest {
    page_id: String,
    lines: Vec<usize>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct VectorTargetRequest {
    page_id: String,
    indices: Vec<usize>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MixedObjectSelectionRequest {
    #[serde(default)]
    images: Vec<ImageTargetRequest>,
    #[serde(default)]
    text: Vec<TextTargetRequest>,
    #[serde(default)]
    vectors: Vec<VectorTargetRequest>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ObjectMatchOptionsRequest {
    scope: String,
    position_tolerance: f64,
    #[serde(default)]
    vector_strictness: Option<String>,
    #[serde(default)]
    text_mode: Option<String>,
    #[serde(default)]
    page_ids: Option<Vec<String>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ObjectGroupMatchReply {
    page_id: String,
    images: Vec<usize>,
    text_lines: Vec<Vec<usize>>,
    vectors: Vec<usize>,
    frame: HighlightReply,
}

fn parse_selection(req: MixedObjectSelectionRequest) -> Result<MixedObjectSelection, JsError> {
    let images = req
        .images
        .into_iter()
        .map(|t| Ok(ImageMatch { page: page_id(&t.page_id)?, index: t.index }))
        .collect::<Result<Vec<_>, JsError>>()?;
    let text = req
        .text
        .into_iter()
        .map(|t| {
            Ok(TextMatchTarget {
                page: page_id(&t.page_id)?,
                lines: t.lines,
                include_rules: false,
                include_images: false,
                band_height: None,
            })
        })
        .collect::<Result<Vec<_>, JsError>>()?;
    let vectors = req
        .vectors
        .into_iter()
        .map(|t| Ok((page_id(&t.page_id)?, t.indices)))
        .collect::<Result<Vec<_>, JsError>>()?;
    Ok(MixedObjectSelection { images, text, vectors })
}

#[wasm_bindgen]
impl Engine {
    #[wasm_bindgen(js_name = deleteObjects)]
    pub fn delete_objects(&mut self, selection: JsValue) -> Result<JsValue, JsError> {
        self.draft = None;
        let req: MixedObjectSelectionRequest = serde_wasm_bindgen::from_value(selection)?;
        let parsed = parse_selection(req)?;
        let library = &self.library;
        let document = self.document.as_mut().ok_or_else(|| JsError::new("no document is open"))?;
        let dirty_pages = document
            .delete_objects(&parsed, library)
            .map_err(fail)?
            .into_iter()
            .map(|id| id.to_string())
            .collect();
        reply(&ChangeReply { dirty_pages, ui_state: None })
    }

    #[wasm_bindgen(js_name = moveObjects)]
    pub fn move_objects(&mut self, selection: JsValue, dx: f64, dy: f64) -> Result<JsValue, JsError> {
        self.draft = None;
        let req: MixedObjectSelectionRequest = serde_wasm_bindgen::from_value(selection)?;
        let parsed = parse_selection(req)?;
        let library = &self.library;
        let document = self.document.as_mut().ok_or_else(|| JsError::new("no document is open"))?;
        let dirty_pages = document
            .move_objects(&parsed, dx, dy, library)
            .map_err(fail)?
            .into_iter()
            .map(|id| id.to_string())
            .collect();
        reply(&ChangeReply { dirty_pages, ui_state: None })
    }

    #[wasm_bindgen(js_name = matchingObjectGroups)]
    pub fn matching_object_groups(
        &self,
        page: &str,
        selection: JsValue,
        options: JsValue,
    ) -> Result<JsValue, JsError> {
        let req: MixedObjectSelectionRequest = serde_wasm_bindgen::from_value(selection)?;
        let opts: ObjectMatchOptionsRequest = serde_wasm_bindgen::from_value(options)?;
        let parsed = parse_selection(req)?;
        let scope = match opts.scope.as_str() {
            "anywhere" => VectorMatchScope::Anywhere,
            _ => VectorMatchScope::SamePosition,
        };
        let vector_strictness = match opts.vector_strictness.as_deref() {
            Some("sameShapeSize") => VectorMatchStrictness::SameShapeSize,
            Some("scaledShape") => VectorMatchStrictness::ScaledShape,
            _ => VectorMatchStrictness::Exact,
        };
        let text_mode = match opts.text_mode.as_deref() {
            Some("pattern") => TextMatchMode::Pattern,
            _ => TextMatchMode::Exact,
        };
        let page_ids: Option<Vec<PageId>> = match opts.page_ids {
            Some(ids) => Some(ids.iter().map(|id| page_id(id)).collect::<Result<Vec<_>, JsError>>()?),
            None => None,
        };
        let match_opts = ObjectMatchOptions {
            scope,
            position_tolerance: opts.position_tolerance,
            vector_strictness,
            text_mode,
            page_ids,
        };
        let matches = self
            .document()?
            .matching_object_groups(page_id(page)?, &parsed, &match_opts, &self.library)
            .map_err(fail)?;
        let replies: Vec<ObjectGroupMatchReply> = matches
            .into_iter()
            .map(|found| ObjectGroupMatchReply {
                page_id: found.page.to_string(),
                images: found.images,
                text_lines: found.text_lines,
                vectors: found.vectors,
                frame: frame_reply(&found.frame),
            })
            .collect();
        reply(&replies)
    }
}
