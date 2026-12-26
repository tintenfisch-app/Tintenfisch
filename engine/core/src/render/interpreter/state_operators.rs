use std::rc::Rc;

use tiny_skia::{BlendMode, LineCap, LineJoin, Mask, PathBuilder, Rect};

use crate::color::{ColorSpace, Rgb};
use crate::content::{ContentParser, Operation};
use crate::geometry::{self, Matrix};
use crate::render::canvas::Canvas;
use crate::render::graphics_state::PaintColor;
use crate::render::interpreter::Interpreter;
use crate::render::pattern::Pattern;
use crate::store::ObjectStore;
use crate::syntax::{Dict, ObjId, Object, Stream};

impl Interpreter<'_> {
    pub(super) fn concat(&mut self, operation: &Operation) {
        let numbers: Vec<f64> = operation.operands.iter().filter_map(Object::as_number).collect();
        if let Some(matrix) = Matrix::from_numbers(&numbers) {
            self.state.ctm = matrix.then(&self.state.ctm);
        }
    }

    pub(super) fn line_or_external_state(&mut self, operation: &Operation, resources: &Dict) {
        let first = operation.operands.first();
        match operation.operator.as_str() {
            "w" => self.set_line_width(first),
            "J" => self.set_line_cap(first),
            "j" => self.set_line_join(first),
            "M" => self.set_miter_limit(first),
            "d" => self.set_dash(first, operation.operands.get(1)),
            _ => {
                let Some(state) = first.and_then(|name| self.resource(resources, "ExtGState", name)) else {
                    return;
                };
                if let Ok(state) = self.context.store.resolve(&state)
                    && let Some(state) = state.as_dict()
                {
                    self.apply_external_state(state, resources);
                }
            }
        }
    }

    fn resolved(&self, value: Option<&Object>) -> Option<Object> {
        value.and_then(|obj| self.context.store.resolve(obj).ok())
    }

    fn set_line_width(&mut self, value: Option<&Object>) {
        if let Some(width) = self.resolved(value).and_then(|obj| obj.as_number()) {
            self.state.line.width = width;
        }
    }

    fn set_line_cap(&mut self, value: Option<&Object>) {
        self.state.line.cap = match self.resolved(value).and_then(|obj| obj.as_int()) {
            Some(1) => LineCap::Round,
            Some(2) => LineCap::Square,
            _ => LineCap::Butt,
        };
    }

    fn set_line_join(&mut self, value: Option<&Object>) {
        self.state.line.join = match self.resolved(value).and_then(|obj| obj.as_int()) {
            Some(1) => LineJoin::Round,
            Some(2) => LineJoin::Bevel,
            _ => LineJoin::Miter,
        };
    }

    fn set_miter_limit(&mut self, value: Option<&Object>) {
        if let Some(limit) = self.resolved(value).and_then(|obj| obj.as_number()) {
            self.state.line.miter_limit = limit;
        }
    }

    fn set_dash(&mut self, lengths: Option<&Object>, phase: Option<&Object>) {
        self.state.line.dash = self
            .resolved(lengths)
            .and_then(|obj| obj.as_array().map(|arr| arr.iter().filter_map(Object::as_number).collect()))
            .unwrap_or_default();
        self.state.line.dash_phase = self.resolved(phase).and_then(|obj| obj.as_number()).unwrap_or(0.0);
    }

    fn apply_external_state(&mut self, state: &Dict, resources: &Dict) {
        self.set_line_width(state.get("LW"));
        if state.contains("LC") {
            self.set_line_cap(state.get("LC"));
        }
        if state.contains("LJ") {
            self.set_line_join(state.get("LJ"));
        }
        self.set_miter_limit(state.get("ML"));
        if let Some(dash) = self.resolved(state.get("D"))
            && let Some(dash) = dash.as_array()
        {
            self.set_dash(dash.first(), dash.get(1));
        }
        if let Some(alpha) = self.resolved(state.get("CA")).and_then(|obj| obj.as_number()) {
            self.state.stroke_alpha = alpha.clamp(0.0, 1.0) as f32;
        }
        if let Some(alpha) = self.resolved(state.get("ca")).and_then(|obj| obj.as_number()) {
            self.state.fill_alpha = alpha.clamp(0.0, 1.0) as f32;
        }
        if let Some(mode) = state.get("BM").and_then(|entry| blend_mode(entry, self.context.store)) {
            self.state.blend = mode;
        }
        if let Some(smask) = state.get("SMask") {
            self.apply_soft_mask(smask, resources);
        }
        if let Some(font_entry) = self.resolved(state.get("Font"))
            && let Some([font, size]) = font_entry.as_array()
        {
            let context = self.context;
            if let Ok(font) = context.fonts.font(font, context.store, context.library) {
                self.state.text.font = Some(font);
                self.state.text.size =
                    self.resolved(Some(size)).and_then(|obj| obj.as_number()).unwrap_or(self.state.text.size);
            }
        }
    }

    fn apply_soft_mask(&mut self, entry: &Object, resources: &Dict) {
        let Ok(resolved) = self.context.store.resolve(entry) else { return };
        if resolved.as_name().is_some_and(|name| name.is("None")) {
            self.state.soft_mask = None;
            return;
        }
        let Some(dict) = resolved.as_dict() else { return };
        let luminosity = match dict.name("S").map(|s| s.as_bytes()) {
            Some(b"Luminosity") => true,
            Some(b"Alpha") => false,
            _ => return,
        };
        let Some(group_ref) = dict.get("G") else { return };
        let group_id = group_ref.as_reference();
        if self.nested_too_deep() || group_id.is_some_and(|id| self.forms.contains(&id)) {
            return;
        }
        let Ok(group_obj) = self.context.store.resolve(group_ref) else { return };
        let Some(stream) = group_obj.as_stream() else { return };
        let backdrop = if luminosity {
            self.resolved(dict.get("BC"))
                .and_then(|obj| {
                    let nums: Vec<f64> = obj.as_array()?.iter().filter_map(Object::as_number).collect();
                    match nums.as_slice() {
                        [g] => Some(Rgb::gray(*g)),
                        [r, g, b] => Some(Rgb::new(*r, *g, *b)),
                        [c, m, y, k] => Some(Rgb::from_cmyk(*c, *m, *y, *k)),
                        _ => None,
                    }
                })
                .unwrap_or(Rgb::BLACK)
        } else {
            Rgb::BLACK
        };
        if let Some(mask) = self.build_soft_mask(group_id, stream, resources, luminosity, backdrop) {
            self.state.soft_mask = Some(mask);
        }
    }

    fn build_soft_mask(
        &self,
        group_id: Option<ObjId>,
        stream: &Stream,
        resources: &Dict,
        luminosity: bool,
        backdrop: Rgb,
    ) -> Option<Rc<Mask>> {
        let (width, height) = (self.canvas.pixmap.width(), self.canvas.pixmap.height());
        let mut mask_canvas = Canvas::transparent(width, height)?;
        if luminosity {
            mask_canvas.pixmap.fill(backdrop.to_skia(1.0));
        }
        let decoded = self.context.store.decode_stream(stream).ok()?;
        let operations = ContentParser::new(&decoded.data, 0).parse(0);
        let form_resources = stream
            .dict
            .get("Resources")
            .and_then(|own| self.context.store.resolve(own).ok())
            .and_then(|own| own.as_dict().cloned())
            .unwrap_or_else(|| resources.clone());
        let matrix = stream
            .dict
            .get("Matrix")
            .and_then(|obj| self.context.store.resolve(obj).ok())
            .and_then(|obj| Matrix::from_object(&obj))
            .unwrap_or(Matrix::IDENTITY);
        let bounds = stream
            .dict
            .get("BBox")
            .and_then(|obj| self.context.store.resolve(obj).ok())
            .and_then(|obj| geometry::Rect::from_object(&obj));
        {
            let mut child = Interpreter::new(self.context, &mut mask_canvas, self.device);
            child.forms = self.forms.clone();
            if let Some(id) = group_id {
                child.forms.push(id);
            }
            child.state.ctm = matrix.then(&self.state.ctm);
            child.base_ctm = child.state.ctm;
            if let Some(bounds) = bounds
                && let Some(rect) =
                    Rect::from_ltrb(bounds.x0 as f32, bounds.y0 as f32, bounds.x1 as f32, bounds.y1 as f32)
            {
                let path = PathBuilder::from_rect(rect);
                child.state.clip = child.canvas.clip(None, &path, tiny_skia::FillRule::Winding, child.user_to_device());
            }
            child.run(&operations, &form_resources);
        }
        let mut mask = Mask::new(width, height)?;
        let out = mask.data_mut();
        for (dst, pixel) in out.iter_mut().zip(mask_canvas.pixmap.pixels()) {
            *dst = if luminosity {
                let lum = 0.299 * pixel.red() as f32 + 0.587 * pixel.green() as f32 + 0.114 * pixel.blue() as f32;
                lum.round().clamp(0.0, 255.0) as u8
            } else {
                pixel.alpha()
            };
        }
        Some(Rc::new(mask))
    }

    pub(super) fn color(&mut self, operation: &Operation, resources: &Dict) {
        if self.locked_color {
            return;
        }
        let numbers: Vec<f64> = operation.operands.iter().filter_map(Object::as_number).collect();
        let stroking = operation.operator.chars().next().is_some_and(|first| first.is_ascii_uppercase());
        let paint = match operation.operator.as_str() {
            "CS" | "cs" => {
                let Some(name) = operation.operands.first() else { return };
                match ColorSpace::read(name, resources, self.context.store) {
                    Ok(space) => PaintColor::new(space),
                    Err(_) => return,
                }
            }
            "SC" | "SCN" | "sc" | "scn" => {
                let space = if stroking { &self.state.stroke.space } else { &self.state.fill.space }.clone();
                let pattern = operation
                    .operands
                    .last()
                    .filter(|_| matches!(space, ColorSpace::Pattern(_)))
                    .and_then(|name| self.resource(resources, "Pattern", name))
                    .and_then(|pattern| Pattern::read(&pattern, resources, self.context.store).ok())
                    .map(Rc::new);
                if numbers.is_empty() && pattern.is_none() {
                    return;
                }
                PaintColor { space, components: numbers, pattern }
            }
            "G" | "g" => PaintColor::solid(ColorSpace::Gray, numbers),
            "RG" | "rg" => PaintColor::solid(ColorSpace::Rgb, numbers),
            _ => PaintColor::solid(ColorSpace::Cmyk, numbers),
        };
        if stroking {
            self.state.stroke = paint;
        } else {
            self.state.fill = paint;
        }
    }
}

fn blend_mode(entry: &Object, store: &ObjectStore) -> Option<BlendMode> {
    let resolved = store.resolve(entry).ok()?;
    let names = match &resolved {
        Object::Array(items) => items
            .iter()
            .filter_map(|item| store.resolve(item).ok().and_then(|obj| obj.as_name().cloned()))
            .collect(),
        other => other.as_name().cloned().into_iter().collect::<Vec<_>>(),
    };
    names.into_iter().find_map(|name| {
        Some(match name.as_bytes() {
            b"Normal" | b"Compatible" => BlendMode::SourceOver,
            b"Multiply" => BlendMode::Multiply,
            b"Screen" => BlendMode::Screen,
            b"Overlay" => BlendMode::Overlay,
            b"Darken" => BlendMode::Darken,
            b"Lighten" => BlendMode::Lighten,
            b"ColorDodge" => BlendMode::ColorDodge,
            b"ColorBurn" => BlendMode::ColorBurn,
            b"HardLight" => BlendMode::HardLight,
            b"SoftLight" => BlendMode::SoftLight,
            b"Difference" => BlendMode::Difference,
            b"Exclusion" => BlendMode::Exclusion,
            b"Hue" => BlendMode::Hue,
            b"Saturation" => BlendMode::Saturation,
            b"Color" => BlendMode::Color,
            b"Luminosity" => BlendMode::Luminosity,
            _ => return None,
        })
    })
}
