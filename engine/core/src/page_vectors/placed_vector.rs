use std::collections::hash_map::DefaultHasher;
use std::fmt::Write as _;
use std::hash::{Hash, Hasher};

use crate::content::{Drawings, PaintKind, PathDraw, PathSegment, PathStyle};
use crate::error::{Error, Result};
use crate::geometry::Matrix;
use crate::page_images::ImageFrame;
use crate::pages::{Page, PageId};
use crate::render::DisplaySpace;
use crate::store::ObjectStore;
use crate::syntax::ObjId;

const GROUP_GAP_PT: f64 = 4.0;
const MAX_GROUP_AREA_SHARE: f64 = 0.45;
const MIN_DISPLAY_SIZE: f64 = 0.5;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DisplayPoint {
    pub x: f64,
    pub y: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub enum DisplaySegment {
    MoveTo { x: f64, y: f64 },
    LineTo { x: f64, y: f64 },
    CubicTo { x1: f64, y1: f64, x2: f64, y2: f64, x: f64, y: f64 },
    Close,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VectorShapeKind {
    Line,
    Rect,
    Path,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct VectorMatch {
    pub page: PageId,
    pub index: usize,
}

#[derive(Clone, Debug, PartialEq)]
pub struct PlacedVector {
    pub scope: Option<ObjId>,
    pub ordinals: Vec<usize>,
    pub paint_ordinal: usize,
    pub paint_operator: String,
    pub matrix: Matrix,
    pub to_display: Matrix,
    pub segments: Vec<PathSegment>,
    pub display_segments: Vec<DisplaySegment>,
    pub svg_d: String,
    pub style: PathStyle,
    pub stroke_width_display: f64,
    pub frame: ImageFrame,
    pub shape_kind: VectorShapeKind,
    pub group_id: usize,
    pub is_form_group: bool,
    pub fingerprint: u64,
}

impl PlacedVector {
    pub fn on_page(store: &ObjectStore, page: &Page) -> Result<Vec<PlacedVector>> {
        let space = DisplaySpace::of(page)?;
        let user_to_display = space.user_to_display();
        let (page_width, page_height) = page.display_size();
        let page_area = (page_width * page_height).max(1.0);
        let drawings = Drawings::of(store, page)?;

        let mut vectors: Vec<PlacedVector> = drawings
            .paths
            .into_iter()
            .filter_map(|draw| PlacedVector::from_draw(draw, &user_to_display))
            .collect();
        assign_groups(&mut vectors, page_area);
        Ok(vectors)
    }

    pub fn nth(store: &ObjectStore, page: &Page, index: usize) -> Result<PlacedVector> {
        PlacedVector::on_page(store, page)?
            .into_iter()
            .nth(index)
            .ok_or_else(|| Error::new(format!("page {} has no vector {index}", page.id)))
    }

    pub fn matches_other(&self, other: &PlacedVector) -> bool {
        if let (Some(left), Some(right)) = (self.scope, other.scope)
            && left == right
            && self.paint_ordinal == other.paint_ordinal
        {
            return true;
        }
        self.fingerprint == other.fingerprint
            && self.style.paint == other.style.paint
            && self.shape_kind == other.shape_kind
    }

    fn from_draw(draw: PathDraw, user_to_display: &Matrix) -> Option<PlacedVector> {
        if draw.segments.is_empty() {
            return None;
        }
        let to_display = draw.matrix.then(user_to_display);
        let display_segments = to_display_segments(&draw.segments, &to_display);
        if display_segments.is_empty() {
            return None;
        }
        let svg_d = build_svg_d(&display_segments, draw.style.closed);
        let stroke_width_display = (draw.style.line_width * to_display.expansion()).max(0.25);
        let pad = if matches!(draw.style.paint, PaintKind::Stroke | PaintKind::FillStroke) {
            stroke_width_display / 2.0
        } else {
            0.0
        };
        let frame = bounds_of_segments(&display_segments, pad)?;
        let shape_kind = classify_shape(&draw.segments);
        let fingerprint = fingerprint_of(&draw, &display_segments, &frame);
        Some(PlacedVector {
            scope: draw.scope,
            ordinals: draw.ordinals,
            paint_ordinal: draw.paint_ordinal,
            paint_operator: draw.paint_operator,
            matrix: draw.matrix,
            to_display,
            segments: draw.segments,
            display_segments,
            svg_d,
            style: draw.style,
            stroke_width_display,
            frame,
            shape_kind,
            group_id: 0,
            is_form_group: draw.scope.is_some(),
            fingerprint,
        })
    }
}

fn to_display_segments(segments: &[PathSegment], matrix: &Matrix) -> Vec<DisplaySegment> {
    let mut out = Vec::with_capacity(segments.len());
    for segment in segments {
        match *segment {
            PathSegment::MoveTo { x, y } => {
                let (x, y) = matrix.apply(x, y);
                out.push(DisplaySegment::MoveTo { x, y });
            }
            PathSegment::LineTo { x, y } => {
                let (x, y) = matrix.apply(x, y);
                out.push(DisplaySegment::LineTo { x, y });
            }
            PathSegment::CubicTo { x1, y1, x2, y2, x, y } => {
                let (x1, y1) = matrix.apply(x1, y1);
                let (x2, y2) = matrix.apply(x2, y2);
                let (x, y) = matrix.apply(x, y);
                out.push(DisplaySegment::CubicTo { x1, y1, x2, y2, x, y });
            }
            PathSegment::Rect { x, y, width, height } => {
                let corners = [(x, y), (x + width, y), (x + width, y + height), (x, y + height)]
                    .map(|(px, py)| matrix.apply(px, py));
                out.push(DisplaySegment::MoveTo { x: corners[0].0, y: corners[0].1 });
                out.push(DisplaySegment::LineTo { x: corners[1].0, y: corners[1].1 });
                out.push(DisplaySegment::LineTo { x: corners[2].0, y: corners[2].1 });
                out.push(DisplaySegment::LineTo { x: corners[3].0, y: corners[3].1 });
                out.push(DisplaySegment::Close);
            }
            PathSegment::Close => out.push(DisplaySegment::Close),
        }
    }
    out
}

pub fn build_svg_d(segments: &[DisplaySegment], close_at_end: bool) -> String {
    let mut out = String::new();
    for segment in segments {
        if !out.is_empty() {
            out.push(' ');
        }
        match *segment {
            DisplaySegment::MoveTo { x, y } => {
                let _ = write!(out, "M{:.2} {:.2}", x, y);
            }
            DisplaySegment::LineTo { x, y } => {
                let _ = write!(out, "L{:.2} {:.2}", x, y);
            }
            DisplaySegment::CubicTo { x1, y1, x2, y2, x, y } => {
                let _ = write!(out, "C{:.2} {:.2} {:.2} {:.2} {:.2} {:.2}", x1, y1, x2, y2, x, y);
            }
            DisplaySegment::Close => out.push('Z'),
        }
    }
    if close_at_end && !out.ends_with('Z') {
        out.push_str(" Z");
    }
    out
}

fn bounds_of_segments(segments: &[DisplaySegment], pad: f64) -> Option<ImageFrame> {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let mut push = |x: f64, y: f64| {
        if x.is_finite() && y.is_finite() {
            min_x = min_x.min(x);
            min_y = min_y.min(y);
            max_x = max_x.max(x);
            max_y = max_y.max(y);
        }
    };
    for segment in segments {
        match *segment {
            DisplaySegment::MoveTo { x, y } | DisplaySegment::LineTo { x, y } => push(x, y),
            DisplaySegment::CubicTo { x1, y1, x2, y2, x, y } => {
                push(x1, y1);
                push(x2, y2);
                push(x, y);
            }
            DisplaySegment::Close => {}
        }
    }
    if !min_x.is_finite() {
        return None;
    }
    let width = (max_x - min_x + pad * 2.0).max(MIN_DISPLAY_SIZE);
    let height = (max_y - min_y + pad * 2.0).max(MIN_DISPLAY_SIZE);
    Some(ImageFrame { x: min_x - pad, y: min_y - pad, width, height, angle: 0.0 })
}

fn classify_shape(segments: &[PathSegment]) -> VectorShapeKind {
    match segments {
        [PathSegment::MoveTo { .. }, PathSegment::LineTo { .. }] => VectorShapeKind::Line,
        [PathSegment::Rect { .. }] => VectorShapeKind::Rect,
        [
            PathSegment::MoveTo { .. },
            PathSegment::LineTo { .. },
            PathSegment::LineTo { .. },
            PathSegment::LineTo { .. },
            PathSegment::Close,
        ] => VectorShapeKind::Rect,
        _ => VectorShapeKind::Path,
    }
}

fn assign_groups(vectors: &mut [PlacedVector], page_area: f64) {
    let count = vectors.len();
    if count == 0 {
        return;
    }
    let mut parent: Vec<usize> = (0..count).collect();
    fn find(parent: &mut [usize], mut node: usize) -> usize {
        while parent[node] != node {
            parent[node] = parent[parent[node]];
            node = parent[node];
        }
        node
    }
    let union = |parent: &mut [usize], a: usize, b: usize| {
        let ra = find(parent, a);
        let rb = find(parent, b);
        if ra != rb {
            parent[rb] = ra;
        }
    };

    let clusterable = |vector: &PlacedVector| vector.frame.width * vector.frame.height < page_area * MAX_GROUP_AREA_SHARE;

    for i in 0..count {
        if let Some(form_i) = vectors[i].scope {
            for j in (i + 1)..count {
                if vectors[j].scope == Some(form_i) {
                    union(&mut parent, i, j);
                }
            }
            continue;
        }
        if !clusterable(&vectors[i]) {
            continue;
        }
        let a = &vectors[i].frame;
        for j in (i + 1)..count {
            if vectors[j].scope.is_some() || !clusterable(&vectors[j]) {
                continue;
            }
            let b = &vectors[j].frame;
            let overlaps = a.x - GROUP_GAP_PT <= b.x + b.width
                && b.x - GROUP_GAP_PT <= a.x + a.width
                && a.y - GROUP_GAP_PT <= b.y + b.height
                && b.y - GROUP_GAP_PT <= a.y + a.height;
            if overlaps {
                union(&mut parent, i, j);
            }
        }
    }

    let mut root_to_id = std::collections::BTreeMap::new();
    let mut next_id = 1usize;
    for i in 0..count {
        let root = find(&mut parent, i);
        let id = *root_to_id.entry(root).or_insert_with(|| {
            let assigned = next_id;
            next_id += 1;
            assigned
        });
        vectors[i].group_id = id;
    }
}

fn fingerprint_of(draw: &PathDraw, segments: &[DisplaySegment], frame: &ImageFrame) -> u64 {
    let mut hasher = DefaultHasher::new();
    let width = frame.width.max(1.0);
    let height = frame.height.max(1.0);
    let quant = |value: f64, origin: f64, span: f64| ((value - origin) / span * 100.0).round() as i64;

    matches!(draw.style.paint, PaintKind::Stroke | PaintKind::FillStroke).hash(&mut hasher);
    matches!(draw.style.paint, PaintKind::Fill | PaintKind::FillStroke).hash(&mut hasher);
    (((width / height) * 20.0).round() as i64).hash(&mut hasher);
    if let Some(color) = draw.style.stroke_color {
        color.map(|c| (c * 20.0).round() as i32).hash(&mut hasher);
    }
    if let Some(color) = draw.style.fill_color {
        color.map(|c| (c * 20.0).round() as i32).hash(&mut hasher);
    }
    segments.len().hash(&mut hasher);
    for segment in segments {
        match *segment {
            DisplaySegment::MoveTo { x, y } => {
                0u8.hash(&mut hasher);
                quant(x, frame.x, width).hash(&mut hasher);
                quant(y, frame.y, height).hash(&mut hasher);
            }
            DisplaySegment::LineTo { x, y } => {
                1u8.hash(&mut hasher);
                quant(x, frame.x, width).hash(&mut hasher);
                quant(y, frame.y, height).hash(&mut hasher);
            }
            DisplaySegment::CubicTo { x1, y1, x2, y2, x, y } => {
                2u8.hash(&mut hasher);
                quant(x1, frame.x, width).hash(&mut hasher);
                quant(y1, frame.y, height).hash(&mut hasher);
                quant(x2, frame.x, width).hash(&mut hasher);
                quant(y2, frame.y, height).hash(&mut hasher);
                quant(x, frame.x, width).hash(&mut hasher);
                quant(y, frame.y, height).hash(&mut hasher);
            }
            DisplaySegment::Close => 3u8.hash(&mut hasher),
        }
    }
    hasher.finish()
}
