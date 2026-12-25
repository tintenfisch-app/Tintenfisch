use std::collections::HashSet;

use crate::color::Rgb;
use crate::content::path_draw::{PaintKind, PathDraw, PathSegment, PathStyle};
use crate::content::{ContentParser, ContentStream, Operation};
use crate::error::Result;
use crate::geometry::Matrix;
use crate::pages::Page;
use crate::store::ObjectStore;
use crate::syntax::{Dict, Name, ObjId, Object};

const MAX_NESTING: usize = 12;
const MITER_REACH: f64 = 5.0;
const STROKES: [&str; 6] = ["S", "s", "B", "B*", "b", "b*"];
const FILLS: [&str; 7] = ["f", "F", "f*", "B", "B*", "b", "b*"];
const PAINTS: [&str; 10] = ["S", "s", "f", "F", "f*", "B", "B*", "b", "b*", "n"];

#[derive(Clone, Debug, PartialEq)]
pub enum ImageSource {
    XObject { name: Name, id: ObjId },
    Inline { dict: Dict, data: Vec<u8> },
}

#[derive(Clone, Debug, PartialEq)]
pub struct ImageDraw {
    pub scope: Option<ObjId>,
    pub ordinal: usize,
    pub source: ImageSource,
    pub matrix: Matrix,
    pub resources: Dict,
}

#[derive(Clone)]
struct DrawState {
    matrix: Matrix,
    line_width: f64,
    stroke_color: Option<[f64; 3]>,
    fill_color: Option<[f64; 3]>,
    dash: Vec<f64>,
    dash_phase: f64,
}

#[derive(Default)]
struct OpenPath {
    ordinals: Vec<usize>,
    points: Vec<(f64, f64)>,
    segments: Vec<PathSegment>,
    current: (f64, f64),
    clips: bool,
}

#[derive(Default)]
pub struct Drawings {
    pub images: Vec<ImageDraw>,
    pub paths: Vec<PathDraw>,
}

struct DrawingWalker<'s> {
    store: &'s ObjectStore,
    drawings: Drawings,
    forms: HashSet<ObjId>,
}

impl Drawings {
    pub fn of(store: &ObjectStore, page: &Page) -> Result<Drawings> {
        let content = ContentStream::load(store, page)?;
        let mut walker = DrawingWalker { store, drawings: Drawings::default(), forms: HashSet::new() };
        let base = DrawState {
            matrix: Matrix::IDENTITY,
            line_width: 1.0,
            stroke_color: Some([0.0, 0.0, 0.0]),
            fill_color: Some([0.0, 0.0, 0.0]),
            dash: Vec::new(),
            dash_phase: 0.0,
        };
        walker.walk(&content.operations, &page.resources, base, None);
        Ok(walker.drawings)
    }
}

impl DrawingWalker<'_> {
    fn walk(&mut self, operations: &[Operation], resources: &Dict, base: DrawState, scope: Option<ObjId>) {
        let mut state = base.clone();
        let mut saved = Vec::new();
        let mut path = OpenPath::default();
        for operation in operations {
            let numbers: Vec<f64> = operation.operands.iter().filter_map(Object::as_number).collect();
            let operator = operation.operator.as_str();
            match operator {
                "q" => saved.push(state.clone()),
                "Q" => state = saved.pop().unwrap_or_else(|| base.clone()),
                "cm" => {
                    if let Some(step) = Matrix::from_numbers(&numbers) {
                        state.matrix = step.then(&state.matrix);
                    }
                }
                "w" => state.line_width = numbers.first().copied().unwrap_or(state.line_width),
                "d" => {
                    if let Some(Object::Array(items)) = operation.operands.first() {
                        state.dash = items.iter().filter_map(Object::as_number).collect();
                    }
                    state.dash_phase = operation.operands.get(1).and_then(Object::as_number).unwrap_or(0.0);
                }
                "G" => state.stroke_color = rgb_of("G", &numbers),
                "RG" => state.stroke_color = rgb_of("RG", &numbers),
                "K" => state.stroke_color = rgb_of("K", &numbers),
                "SC" | "SCN" => state.stroke_color = rgb_of(operator, &numbers),
                "g" => state.fill_color = rgb_of("g", &numbers),
                "rg" => state.fill_color = rgb_of("rg", &numbers),
                "k" => state.fill_color = rgb_of("k", &numbers),
                "sc" | "scn" => state.fill_color = rgb_of(operator, &numbers),
                "m" => {
                    path.ordinals.push(operation.ordinal);
                    if let [x, y] = numbers[..] {
                        path.segments.push(PathSegment::MoveTo { x, y });
                        path.points.push(state.matrix.apply(x, y));
                        path.current = (x, y);
                    }
                }
                "l" => {
                    path.ordinals.push(operation.ordinal);
                    if let [x, y] = numbers[..] {
                        path.segments.push(PathSegment::LineTo { x, y });
                        path.points.push(state.matrix.apply(x, y));
                        path.current = (x, y);
                    }
                }
                "c" => {
                    path.ordinals.push(operation.ordinal);
                    if let [x1, y1, x2, y2, x, y] = numbers[..] {
                        path.segments.push(PathSegment::CubicTo { x1, y1, x2, y2, x, y });
                        path.points.extend([(x1, y1), (x2, y2), (x, y)].map(|(px, py)| state.matrix.apply(px, py)));
                        path.current = (x, y);
                    }
                }
                "v" => {
                    path.ordinals.push(operation.ordinal);
                    if let [x2, y2, x, y] = numbers[..] {
                        let (x1, y1) = path.current;
                        path.segments.push(PathSegment::CubicTo { x1, y1, x2, y2, x, y });
                        path.points.extend([(x2, y2), (x, y)].map(|(px, py)| state.matrix.apply(px, py)));
                        path.current = (x, y);
                    }
                }
                "y" => {
                    path.ordinals.push(operation.ordinal);
                    if let [x1, y1, x, y] = numbers[..] {
                        path.segments.push(PathSegment::CubicTo { x1, y1, x2: x, y2: y, x, y });
                        path.points.extend([(x1, y1), (x, y)].map(|(px, py)| state.matrix.apply(px, py)));
                        path.current = (x, y);
                    }
                }
                "h" => {
                    path.ordinals.push(operation.ordinal);
                    path.segments.push(PathSegment::Close);
                }
                "re" => {
                    path.ordinals.push(operation.ordinal);
                    if let [x, y, width, height] = numbers[..] {
                        path.segments.push(PathSegment::Rect { x, y, width, height });
                        let corners = [(x, y), (x + width, y), (x + width, y + height), (x, y + height)];
                        path.points.extend(corners.map(|(x, y)| state.matrix.apply(x, y)));
                        path.current = (x, y);
                    }
                }
                "W" | "W*" => {
                    path.ordinals.push(operation.ordinal);
                    path.clips = true;
                }
                _ if PAINTS.contains(&operator) => {
                    let mut finished = std::mem::take(&mut path);
                    if !finished.clips && operator != "n" && !finished.segments.is_empty() {
                        finished.ordinals.push(operation.ordinal);
                        let is_stroke = STROKES.contains(&operator);
                        let is_fill = FILLS.contains(&operator);
                        let paint = match (is_stroke, is_fill) {
                            (true, true) => PaintKind::FillStroke,
                            (true, false) => PaintKind::Stroke,
                            _ => PaintKind::Fill,
                        };
                        let reach = if is_stroke {
                            state.line_width.max(1.0) * state.matrix.expansion() * MITER_REACH
                        } else {
                            0.0
                        };
                        let OpenPath { ordinals, points, segments, .. } = finished;
                        let style = PathStyle {
                            paint,
                            even_odd: matches!(operator, "f*" | "B*" | "b*"),
                            closed: matches!(operator, "s" | "b" | "b*"),
                            stroke_color: is_stroke.then_some(state.stroke_color).flatten(),
                            fill_color: is_fill.then_some(state.fill_color).flatten(),
                            line_width: state.line_width,
                            dash: state.dash.clone(),
                            dash_phase: state.dash_phase,
                        };
                        self.drawings.paths.push(PathDraw {
                            scope,
                            ordinals,
                            points,
                            reach,
                            segments,
                            matrix: state.matrix,
                            style,
                            paint_ordinal: operation.ordinal,
                            paint_operator: operator.to_string(),
                        });
                    }
                }
                "BI" => {
                    if let (Some(Object::Dict(dict)), Some(Object::String(data))) =
                        (operation.operands.first(), operation.operands.get(1))
                    {
                        let source = ImageSource::Inline { dict: dict.clone(), data: data.clone() };
                        self.drawings.images.push(ImageDraw {
                            scope,
                            ordinal: operation.ordinal,
                            source,
                            matrix: state.matrix,
                            resources: resources.clone(),
                        });
                    }
                }
                "Do" => self.draw(operation, resources, &state, scope),
                _ => {}
            }
        }
    }

    fn draw(&mut self, operation: &Operation, resources: &Dict, state: &DrawState, scope: Option<ObjId>) {
        let Some(name) = operation.operands.first().and_then(Object::as_name) else { return };
        let xobjects = resources.get("XObject").and_then(|xobjects| self.store.resolve(xobjects).ok());
        let Some(id) = xobjects
            .as_ref()
            .and_then(Object::as_dict)
            .and_then(|xobjects| xobjects.get_name(name))
            .and_then(Object::as_reference)
        else {
            return;
        };
        let Ok(object) = self.store.object(id) else { return };
        let Some(stream) = object.as_stream() else { return };
        if name.is(crate::themes::THEME_XOBJECT_NAME)
            || stream.dict.get(crate::themes::THEME_MARKER_KEY).is_some()
        {
            return;
        }
        if stream.dict.name("Subtype").is_some_and(|subtype| subtype.is("Image")) {
            self.drawings.images.push(ImageDraw {
                scope,
                ordinal: operation.ordinal,
                source: ImageSource::XObject { name: name.clone(), id },
                matrix: state.matrix,
                resources: resources.clone(),
            });
            return;
        }
        if self.forms.len() >= MAX_NESTING || !self.forms.insert(id) {
            return;
        }
        let Ok(decoded) = self.store.decode_stream(stream) else { return };
        let form_matrix = stream.dict.get("Matrix").and_then(Matrix::from_object).unwrap_or(Matrix::IDENTITY);
        let form_resources = stream
            .dict
            .get("Resources")
            .and_then(|own| self.store.resolve(own).ok())
            .and_then(|own| own.as_dict().cloned())
            .unwrap_or_else(|| resources.clone());
        let operations = ContentParser::new(&decoded.data, 0).parse(0);
        let inner = DrawState { matrix: form_matrix.then(&state.matrix), ..state.clone() };
        self.walk(&operations, &form_resources, inner, Some(id));
        self.forms.remove(&id);
    }
}

fn rgb_of(_operator: &str, numbers: &[f64]) -> Option<[f64; 3]> {
    match *numbers {
        [gray] => {
            let rgb = Rgb::gray(gray);
            Some([rgb.r as f64, rgb.g as f64, rgb.b as f64])
        }
        [r, g, b] => {
            let rgb = Rgb::new(r, g, b);
            Some([rgb.r as f64, rgb.g as f64, rgb.b as f64])
        }
        [c, m, y, k] => {
            let rgb = Rgb::from_cmyk(c, m, y, k);
            Some([rgb.r as f64, rgb.g as f64, rgb.b as f64])
        }
        _ => None,
    }
}
