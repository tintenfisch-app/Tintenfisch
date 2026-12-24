use crate::geometry::{Matrix, Quad};
use crate::syntax::ObjId;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum PathSegment {
    MoveTo { x: f64, y: f64 },
    LineTo { x: f64, y: f64 },
    CubicTo { x1: f64, y1: f64, x2: f64, y2: f64, x: f64, y: f64 },
    Rect { x: f64, y: f64, width: f64, height: f64 },
    Close,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PaintKind {
    Stroke,
    Fill,
    FillStroke,
}

#[derive(Clone, Debug, PartialEq)]
pub struct PathStyle {
    pub paint: PaintKind,
    pub even_odd: bool,
    pub closed: bool,
    pub stroke_color: Option<[f64; 3]>,
    pub fill_color: Option<[f64; 3]>,
    pub line_width: f64,
    pub dash: Vec<f64>,
    pub dash_phase: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct PathDraw {
    pub scope: Option<ObjId>,
    pub ordinals: Vec<usize>,
    pub points: Vec<(f64, f64)>,
    pub reach: f64,
    pub segments: Vec<PathSegment>,
    pub matrix: Matrix,
    pub style: PathStyle,
    pub paint_ordinal: usize,
    pub paint_operator: String,
}

impl PathDraw {
    pub fn lies_within(&self, area: &Quad) -> bool {
        let reach = self.reach;
        !self.points.is_empty()
            && self.points.iter().all(|&(x, y)| {
                [(-reach, -reach), (reach, -reach), (reach, reach), (-reach, reach)]
                    .iter()
                    .all(|(dx, dy)| area.contains((x + dx, y + dy)))
            })
    }
}
