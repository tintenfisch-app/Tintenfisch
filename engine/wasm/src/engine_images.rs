use serde::{Deserialize, Serialize};
use tintenfisch::document::ImageMatch;
use tintenfisch::page_images::ImageFrame;
use tintenfisch::page_vectors::VectorMatchScope;
use tintenfisch::pages::PageId;
use wasm_bindgen::prelude::*;

use crate::engine::{Engine, page_id};
use crate::replies::{ChangeReply, HighlightReply, fail, frame_reply, reply};

#[derive(Deserialize)]
struct FrameRequest {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    angle: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct InsertedImageReply {
    index: usize,
    dirty_pages: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ImageMatchReply {
    page_id: String,
    index: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImageTargetRequest {
    page_id: String,
    index: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImageMatchOptionsRequest {
    scope: String,
    position_tolerance: f64,
    #[serde(default)]
    page_ids: Option<Vec<String>>,
}

#[wasm_bindgen]
impl Engine {
    pub fn images(&self, page: &str) -> Result<JsValue, JsError> {
        let frames = self.document()?.images(page_id(page)?).map_err(fail)?;
        reply(&frames.iter().map(frame_reply).collect::<Vec<HighlightReply>>())
    }

    #[wasm_bindgen(js_name = matchingImages)]
    pub fn matching_images(&self, page: &str, index: usize) -> Result<JsValue, JsError> {
        let matches = self.document()?.matching_images(page_id(page)?, index).map_err(fail)?;
        let entries: Vec<ImageMatchReply> =
            matches.into_iter().map(|found| ImageMatchReply { page_id: found.page.to_string(), index: found.index }).collect();
        reply(&entries)
    }

    #[wasm_bindgen(js_name = insertImage)]
    pub fn insert_image(&mut self, page: &str, data: &[u8], x: f64, y: f64) -> Result<JsValue, JsError> {
        self.draft = None;
        let index = self.document_mut()?.insert_image(page_id(page)?, data, (x, y)).map_err(fail)?;
        reply(&InsertedImageReply { index, dirty_pages: vec![page.to_string()] })
    }

    #[wasm_bindgen(js_name = moveImage)]
    pub fn move_image(&mut self, page: &str, index: usize, frame: JsValue) -> Result<JsValue, JsError> {
        let FrameRequest { x, y, width, height, angle } = serde_wasm_bindgen::from_value(frame)?;
        self.draft = None;
        let frame = ImageFrame { x, y, width, height, angle };
        self.document_mut()?.move_image(page_id(page)?, index, &frame).map_err(fail)?;
        reply(&ChangeReply { dirty_pages: vec![page.to_string()], ui_state: None })
    }

    #[wasm_bindgen(js_name = replaceImage)]
    pub fn replace_image(&mut self, page: &str, index: usize, data: &[u8]) -> Result<JsValue, JsError> {
        self.draft = None;
        self.document_mut()?.replace_image(page_id(page)?, index, data).map_err(fail)?;
        reply(&ChangeReply { dirty_pages: vec![page.to_string()], ui_state: None })
    }

    #[wasm_bindgen(js_name = setFocusedImage)]
    pub fn set_focused_image(&mut self, page: Option<String>, index: Option<usize>) -> Result<JsValue, JsError> {
        let next = match (page, index) {
            (Some(page), Some(index)) => Some((page_id(&page)?, index)),
            _ => None,
        };
        let previous = self.focused_image;
        if previous == next {
            return reply(&ChangeReply::default());
        }
        self.focused_image = next;
        let mut dirty_pages = Vec::new();
        if let Some((prev_page, _)) = previous {
            dirty_pages.push(prev_page.to_string());
        }
        if let Some((next_page, _)) = next {
            let label = next_page.to_string();
            if !dirty_pages.contains(&label) {
                dirty_pages.push(label);
            }
        }
        reply(&ChangeReply { dirty_pages, ui_state: None })
    }

    #[wasm_bindgen(js_name = deleteImage)]
    pub fn delete_image(&mut self, page: &str, index: usize) -> Result<JsValue, JsError> {
        self.draft = None;
        self.focused_image = None;
        self.document_mut()?.delete_image(page_id(page)?, index).map_err(fail)?;
        reply(&ChangeReply { dirty_pages: vec![page.to_string()], ui_state: None })
    }

    #[wasm_bindgen(js_name = deleteMatchingImages)]
    pub fn delete_matching_images(&mut self, page: &str, index: usize) -> Result<JsValue, JsError> {
        self.draft = None;
        self.focused_image = None;
        let dirty_pages = self
            .document_mut()?
            .delete_matching_images(page_id(page)?, index)
            .map_err(fail)?
            .into_iter()
            .map(|id| id.to_string())
            .collect();
        reply(&ChangeReply { dirty_pages, ui_state: None })
    }

    #[wasm_bindgen(js_name = matchingImagesWithOptions)]
    pub fn matching_images_with_options(&self, page: &str, index: usize, options: JsValue) -> Result<JsValue, JsError> {
        let req: ImageMatchOptionsRequest = serde_wasm_bindgen::from_value(options)?;
        let scope = match req.scope.as_str() {
            "anywhere" => VectorMatchScope::Anywhere,
            _ => VectorMatchScope::SamePosition,
        };
        let page_ids: Option<Vec<PageId>> = match req.page_ids {
            Some(ids) => Some(ids.iter().map(|id| page_id(id)).collect::<Result<Vec<_>, JsError>>()?),
            None => None,
        };
        let matches = self
            .document()?
            .matching_images_with_options(page_id(page)?, index, scope, req.position_tolerance, page_ids.as_deref())
            .map_err(fail)?;
        let entries: Vec<ImageMatchReply> = matches
            .into_iter()
            .map(|found| ImageMatchReply { page_id: found.page.to_string(), index: found.index })
            .collect();
        reply(&entries)
    }

    #[wasm_bindgen(js_name = deleteImagesMany)]
    pub fn delete_images_many(&mut self, targets: JsValue) -> Result<JsValue, JsError> {
        self.draft = None;
        self.focused_image = None;
        let reqs: Vec<ImageTargetRequest> = serde_wasm_bindgen::from_value(targets)?;
        let parsed: Vec<ImageMatch> = reqs
            .into_iter()
            .map(|t| Ok(ImageMatch { page: page_id(&t.page_id)?, index: t.index }))
            .collect::<Result<Vec<_>, JsError>>()?;
        let dirty_pages = self
            .document_mut()?
            .delete_images_many(&parsed)
            .map_err(fail)?
            .into_iter()
            .map(|id| id.to_string())
            .collect();
        reply(&ChangeReply { dirty_pages, ui_state: None })
    }

    #[wasm_bindgen(js_name = moveImagesMany)]
    pub fn move_images_many(&mut self, targets: JsValue, dx: f64, dy: f64) -> Result<JsValue, JsError> {
        self.draft = None;
        let reqs: Vec<ImageTargetRequest> = serde_wasm_bindgen::from_value(targets)?;
        let parsed: Vec<ImageMatch> = reqs
            .into_iter()
            .map(|t| Ok(ImageMatch { page: page_id(&t.page_id)?, index: t.index }))
            .collect::<Result<Vec<_>, JsError>>()?;
        let dirty_pages = self
            .document_mut()?
            .move_images_many(&parsed, dx, dy)
            .map_err(fail)?
            .into_iter()
            .map(|id| id.to_string())
            .collect();
        reply(&ChangeReply { dirty_pages, ui_state: None })
    }

    #[wasm_bindgen(js_name = replaceImagesMany)]
    pub fn replace_images_many(&mut self, targets: JsValue, data: &[u8]) -> Result<JsValue, JsError> {
        self.draft = None;
        let reqs: Vec<ImageTargetRequest> = serde_wasm_bindgen::from_value(targets)?;
        let parsed: Vec<ImageMatch> = reqs
            .into_iter()
            .map(|t| Ok(ImageMatch { page: page_id(&t.page_id)?, index: t.index }))
            .collect::<Result<Vec<_>, JsError>>()?;
        let dirty_pages = self
            .document_mut()?
            .replace_images_many(&parsed, data)
            .map_err(fail)?
            .into_iter()
            .map(|id| id.to_string())
            .collect();
        reply(&ChangeReply { dirty_pages, ui_state: None })
    }
}
