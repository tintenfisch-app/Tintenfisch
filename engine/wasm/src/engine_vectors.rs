use serde::{Deserialize, Serialize};
use tintenfisch::content::PaintKind;
use tintenfisch::geometry::Matrix;
use tintenfisch::page_vectors::{
    DisplaySegment, PlacedVector, VectorMatchOptions, VectorMatchScope, VectorMatchStrictness, VectorOrder,
    VectorShapeKind, VectorStylePatch,
};
use wasm_bindgen::prelude::*;

use crate::engine::{Engine, page_id};
use crate::replies::{ChangeReply, HighlightReply, fail, frame_reply, reply};

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum DisplaySegmentReply {
    MoveTo { x: f64, y: f64 },
    LineTo { x: f64, y: f64 },
    CubicTo { x1: f64, y1: f64, x2: f64, y2: f64, x: f64, y: f64 },
    Close,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum DisplaySegmentRequest {
    MoveTo { x: f64, y: f64 },
    LineTo { x: f64, y: f64 },
    CubicTo { x1: f64, y1: f64, x2: f64, y2: f64, x: f64, y: f64 },
    Close,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct VectorReply {
    index: usize,
    frame: HighlightReply,
    svg_d: String,
    segments: Vec<DisplaySegmentReply>,
    paint: &'static str,
    even_odd: bool,
    stroke_color: Option<[f64; 3]>,
    fill_color: Option<[f64; 3]>,
    line_width: f64,
    dash: Vec<f64>,
    shape_kind: &'static str,
    group_id: usize,
    is_form_group: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct VectorMatchReply {
    page_id: String,
    index: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct VectorMatchOptionsRequest {
    scope: String,
    strictness: String,
    #[serde(default)]
    position_tolerance: Option<f64>,
    #[serde(default)]
    page_ids: Option<Vec<String>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct VectorGroupMatchReply {
    page_id: String,
    indices: Vec<usize>,
    frame: HighlightReply,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct VectorPageTargetRequest {
    page_id: String,
    indices: Vec<usize>,
}

#[derive(Deserialize)]
struct MatrixRequest {
    a: f64,
    b: f64,
    c: f64,
    d: f64,
    e: f64,
    f: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct VectorStylePatchRequest {
    #[serde(default)]
    stroke_color: Option<Option<[f64; 3]>>,
    #[serde(default)]
    fill_color: Option<Option<[f64; 3]>>,
    #[serde(default)]
    line_width: Option<f64>,
    #[serde(default)]
    dash: Option<Vec<f64>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct VectorDeleteTargetRequest {
    page_id: String,
    indices: Vec<usize>,
}

fn vector_reply(index: usize, vector: &PlacedVector) -> VectorReply {
    VectorReply {
        index,
        frame: frame_reply(&vector.frame),
        svg_d: vector.svg_d.clone(),
        segments: vector
            .display_segments
            .iter()
            .map(|segment| match *segment {
                DisplaySegment::MoveTo { x, y } => DisplaySegmentReply::MoveTo { x, y },
                DisplaySegment::LineTo { x, y } => DisplaySegmentReply::LineTo { x, y },
                DisplaySegment::CubicTo { x1, y1, x2, y2, x, y } => {
                    DisplaySegmentReply::CubicTo { x1, y1, x2, y2, x, y }
                }
                DisplaySegment::Close => DisplaySegmentReply::Close,
            })
            .collect(),
        paint: match vector.style.paint {
            PaintKind::Stroke => "stroke",
            PaintKind::Fill => "fill",
            PaintKind::FillStroke => "fillStroke",
        },
        even_odd: vector.style.even_odd,
        stroke_color: vector.style.stroke_color,
        fill_color: vector.style.fill_color,
        line_width: vector.stroke_width_display,
        dash: vector.style.dash.clone(),
        shape_kind: match vector.shape_kind {
            VectorShapeKind::Line => "line",
            VectorShapeKind::Rect => "rect",
            VectorShapeKind::Path => "path",
        },
        group_id: vector.group_id,
        is_form_group: vector.is_form_group,
    }
}

#[wasm_bindgen]
impl Engine {
    pub fn vectors(&self, page: &str) -> Result<JsValue, JsError> {
        let vectors = self.document()?.vectors(page_id(page)?).map_err(fail)?;
        let replies: Vec<VectorReply> = vectors.iter().enumerate().map(|(i, v)| vector_reply(i, v)).collect();
        reply(&replies)
    }

    #[wasm_bindgen(js_name = matchingVectors)]
    pub fn matching_vectors(&self, page: &str, index: usize) -> Result<JsValue, JsError> {
        let matches = self.document()?.matching_vectors(page_id(page)?, index).map_err(fail)?;
        let replies: Vec<VectorMatchReply> =
            matches.into_iter().map(|found| VectorMatchReply { page_id: found.page.to_string(), index: found.index }).collect();
        reply(&replies)
    }

    #[wasm_bindgen(js_name = matchingVectorGroups)]
    pub fn matching_vector_groups(
        &self,
        page: &str,
        indices: Vec<usize>,
        options: JsValue,
    ) -> Result<JsValue, JsError> {
        let req: VectorMatchOptionsRequest = serde_wasm_bindgen::from_value(options)?;
        let scope = match req.scope.as_str() {
            "samePosition" => VectorMatchScope::SamePosition,
            "anywhere" => VectorMatchScope::Anywhere,
            other => return Err(JsError::new(&format!("unknown vector match scope: {other}"))),
        };
        let strictness = match req.strictness.as_str() {
            "exact" => VectorMatchStrictness::Exact,
            "sameShapeSize" => VectorMatchStrictness::SameShapeSize,
            "scaledShape" => VectorMatchStrictness::ScaledShape,
            other => return Err(JsError::new(&format!("unknown vector match strictness: {other}"))),
        };
        let page_ids = req
            .page_ids
            .map(|ids| ids.into_iter().map(|id| page_id(&id)).collect::<Result<Vec<_>, JsError>>())
            .transpose()?;
        let opts = VectorMatchOptions {
            scope,
            strictness,
            position_tolerance: req.position_tolerance.unwrap_or(4.0).max(0.5),
            page_ids,
        };
        let matches = self
            .document()?
            .matching_vector_groups(page_id(page)?, &indices, &opts)
            .map_err(fail)?;
        let replies: Vec<VectorGroupMatchReply> = matches
            .into_iter()
            .map(|found| VectorGroupMatchReply {
                page_id: found.page.to_string(),
                indices: found.indices,
                frame: frame_reply(&found.frame),
            })
            .collect();
        reply(&replies)
    }

    #[wasm_bindgen(js_name = transformVectorsMany)]
    pub fn transform_vectors_many(&mut self, targets: JsValue, matrix: JsValue) -> Result<JsValue, JsError> {
        let reqs: Vec<VectorPageTargetRequest> = serde_wasm_bindgen::from_value(targets)?;
        let targets: Vec<_> = reqs
            .into_iter()
            .map(|req| Ok((page_id(&req.page_id)?, req.indices)))
            .collect::<Result<Vec<_>, JsError>>()?;
        let MatrixRequest { a, b, c, d, e, f } = serde_wasm_bindgen::from_value(matrix)?;
        self.draft = None;
        let dirty_pages = self
            .document_mut()?
            .transform_vectors_many(&targets, Matrix::new(a, b, c, d, e, f))
            .map_err(fail)?
            .into_iter()
            .map(|id| id.to_string())
            .collect();
        reply(&ChangeReply { dirty_pages, ui_state: None })
    }

    #[wasm_bindgen(js_name = restyleVectorsMany)]
    pub fn restyle_vectors_many(&mut self, targets: JsValue, style: JsValue) -> Result<JsValue, JsError> {
        let reqs: Vec<VectorPageTargetRequest> = serde_wasm_bindgen::from_value(targets)?;
        let targets: Vec<_> = reqs
            .into_iter()
            .map(|req| Ok((page_id(&req.page_id)?, req.indices)))
            .collect::<Result<Vec<_>, JsError>>()?;
        let req: VectorStylePatchRequest = serde_wasm_bindgen::from_value(style)?;
        self.draft = None;
        let patch = VectorStylePatch {
            stroke_color: req.stroke_color,
            fill_color: req.fill_color,
            line_width: req.line_width,
            dash: req.dash,
        };
        let dirty_pages = self
            .document_mut()?
            .restyle_vectors_many(&targets, &patch)
            .map_err(fail)?
            .into_iter()
            .map(|id| id.to_string())
            .collect();
        reply(&ChangeReply { dirty_pages, ui_state: None })
    }

    #[wasm_bindgen(js_name = transformVectors)]
    pub fn transform_vectors(&mut self, page: &str, indices: Vec<usize>, matrix: JsValue) -> Result<JsValue, JsError> {
        let MatrixRequest { a, b, c, d, e, f } = serde_wasm_bindgen::from_value(matrix)?;
        self.draft = None;
        self.document_mut()?
            .transform_vectors(page_id(page)?, &indices, Matrix::new(a, b, c, d, e, f))
            .map_err(fail)?;
        reply(&ChangeReply { dirty_pages: vec![page.to_string()], ui_state: None })
    }

    #[wasm_bindgen(js_name = restyleVectors)]
    pub fn restyle_vectors(&mut self, page: &str, indices: Vec<usize>, style: JsValue) -> Result<JsValue, JsError> {
        let req: VectorStylePatchRequest = serde_wasm_bindgen::from_value(style)?;
        self.draft = None;
        let patch = VectorStylePatch {
            stroke_color: req.stroke_color,
            fill_color: req.fill_color,
            line_width: req.line_width,
            dash: req.dash,
        };
        self.document_mut()?.restyle_vectors(page_id(page)?, &indices, &patch).map_err(fail)?;
        reply(&ChangeReply { dirty_pages: vec![page.to_string()], ui_state: None })
    }

    #[wasm_bindgen(js_name = reshapeVector)]
    pub fn reshape_vector(&mut self, page: &str, index: usize, segments: JsValue) -> Result<JsValue, JsError> {
        let reqs: Vec<DisplaySegmentRequest> = serde_wasm_bindgen::from_value(segments)?;
        let segments: Vec<DisplaySegment> = reqs
            .into_iter()
            .map(|seg| match seg {
                DisplaySegmentRequest::MoveTo { x, y } => DisplaySegment::MoveTo { x, y },
                DisplaySegmentRequest::LineTo { x, y } => DisplaySegment::LineTo { x, y },
                DisplaySegmentRequest::CubicTo { x1, y1, x2, y2, x, y } => {
                    DisplaySegment::CubicTo { x1, y1, x2, y2, x, y }
                }
                DisplaySegmentRequest::Close => DisplaySegment::Close,
            })
            .collect();
        self.draft = None;
        self.document_mut()?.reshape_vector(page_id(page)?, index, &segments).map_err(fail)?;
        reply(&ChangeReply { dirty_pages: vec![page.to_string()], ui_state: None })
    }

    #[wasm_bindgen(js_name = reorderVectors)]
    pub fn reorder_vectors(&mut self, page: &str, indices: Vec<usize>, order: &str) -> Result<JsValue, JsError> {
        let order = match order {
            "front" => VectorOrder::Front,
            "back" => VectorOrder::Back,
            other => return Err(JsError::new(&format!("unknown vector order: {other}"))),
        };
        self.draft = None;
        self.document_mut()?.reorder_vectors(page_id(page)?, &indices, order).map_err(fail)?;
        reply(&ChangeReply { dirty_pages: vec![page.to_string()], ui_state: None })
    }

    #[wasm_bindgen(js_name = deleteVectors)]
    pub fn delete_vectors(&mut self, targets: JsValue) -> Result<JsValue, JsError> {
        let reqs: Vec<VectorDeleteTargetRequest> = serde_wasm_bindgen::from_value(targets)?;
        let targets: Vec<_> = reqs
            .into_iter()
            .map(|req| Ok((page_id(&req.page_id)?, req.indices)))
            .collect::<Result<Vec<_>, JsError>>()?;
        self.draft = None;
        let dirty_pages = self
            .document_mut()?
            .delete_vectors(&targets)
            .map_err(fail)?
            .into_iter()
            .map(|id| id.to_string())
            .collect();
        reply(&ChangeReply { dirty_pages, ui_state: None })
    }

    #[wasm_bindgen(js_name = exportVectorsSvg)]
    pub fn export_vectors_svg(&self, page: &str, indices: Vec<usize>) -> Result<String, JsError> {
        self.document()?.export_vectors_svg(page_id(page)?, &indices).map_err(fail)
    }

    #[wasm_bindgen(js_name = insertSvg)]
    pub fn insert_svg(&mut self, page: &str, svg: &str, x: f64, y: f64) -> Result<JsValue, JsError> {
        self.draft = None;
        self.document_mut()?.insert_svg(page_id(page)?, svg, (x, y)).map_err(fail)?;
        reply(&ChangeReply { dirty_pages: vec![page.to_string()], ui_state: None })
    }

    #[wasm_bindgen(js_name = replaceVectorsWithSvg)]
    pub fn replace_vectors_with_svg(&mut self, page: &str, indices: Vec<usize>, svg: &str) -> Result<JsValue, JsError> {
        self.draft = None;
        self.document_mut()?.replace_vectors_with_svg(page_id(page)?, &indices, svg).map_err(fail)?;
        reply(&ChangeReply { dirty_pages: vec![page.to_string()], ui_state: None })
    }
}
