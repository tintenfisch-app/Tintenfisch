use tiny_skia::{BlendMode, FillRule, PathBuilder, Rect};

use crate::content::{ContentParser, ImageSource, Operation};
use crate::geometry::{self, Matrix};
use crate::render::canvas::Canvas;
use crate::render::interpreter::Interpreter;
use crate::syntax::{Dict, ObjId, Object, Stream};

impl Interpreter<'_> {
    pub(super) fn draw_xobject(&mut self, operation: &Operation, resources: &Dict) {
        let Some(reference) = operation.operands.first().and_then(|name| self.resource(resources, "XObject", name))
        else {
            return;
        };
        let Some(id) = reference.as_reference() else { return };
        let Ok(object) = self.context.store.object(id) else { return };
        let Some(stream) = object.as_stream() else { return };
        match stream.dict.name("Subtype").map(|subtype| subtype.as_bytes()) {
            Some(b"Image") => self.draw_image_xobject(id, stream, resources),
            Some(b"Form") => self.draw_form(id, stream, resources, None),
            _ => {}
        }
    }

    pub fn draw_appearance(&mut self, id: ObjId, placement: Matrix, resources: &Dict, opacity: f32) {
        let Ok(object) = self.context.store.object(id) else { return };
        let Some(stream) = object.as_stream() else { return };
        self.save();
        self.state.ctm = placement.then(&self.state.ctm);
        let forced = (opacity < 1.0 - f32::EPSILON).then_some(opacity.clamp(0.0, 1.0));
        self.draw_form(id, stream, resources, forced);
        self.restore();
    }

    pub fn draw_generated(
        &mut self,
        content: &[u8],
        resources: &Dict,
        bounds: geometry::Rect,
        placement: Matrix,
        opacity: f32,
    ) {
        self.save();
        self.state.ctm = placement.then(&self.state.ctm);
        let operations = ContentParser::new(content, 0).parse(0);
        if opacity < 1.0 - f32::EPSILON {
            self.draw_group(&operations, resources, Matrix::IDENTITY, Some(bounds), opacity.clamp(0.0, 1.0));
        } else {
            self.draw_operations(&operations, resources, Matrix::IDENTITY, Some(bounds));
        }
        self.restore();
    }

    pub fn draw_focused_image(&mut self, source: &ImageSource, matrix: Matrix, resources: &Dict) {
        self.save();
        self.state.ctm = matrix;
        self.state.fill_alpha = 1.0;
        self.state.stroke_alpha = 1.0;
        self.state.blend = BlendMode::SourceOver;
        self.state.clip = None;
        self.state.soft_mask = None;
        match source {
            ImageSource::XObject { id, .. } => {
                if let Ok(object) = self.context.store.object(*id)
                    && let Some(stream) = object.as_stream()
                {
                    self.draw_image_xobject(*id, stream, resources);
                }
            }
            ImageSource::Inline { dict, data } => {
                let operation = Operation {
                    ordinal: 0,
                    segment: 0,
                    span: 0..0,
                    operator: "BI".to_string(),
                    operands: vec![Object::Dict(dict.clone()), Object::String(data.clone())],
                };
                self.draw_inline_image(&operation, resources);
            }
        }
        self.restore();
    }

    fn is_transparency_group(&self, stream: &Stream) -> bool {
        let Some(group) = stream.dict.get("Group") else { return false };
        let Ok(resolved) = self.context.store.resolve(group) else { return false };
        resolved.as_dict().and_then(|dict| dict.name("S")).is_some_and(|s| s.is("Transparency"))
    }

    fn draw_form(&mut self, id: ObjId, stream: &Stream, resources: &Dict, forced_opacity: Option<f32>) {
        if self.nested_too_deep() || self.forms.contains(&id) {
            return;
        }
        let Ok(decoded) = self.context.store.decode_stream(stream) else { return };
        let operations = ContentParser::new(&decoded.data, 0).parse(0);
        let form_resources = stream
            .dict
            .get("Resources")
            .and_then(|resources| self.context.store.resolve(resources).ok())
            .and_then(|resources| resources.as_dict().cloned())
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
        self.forms.push(id);
        if self.is_transparency_group(stream) || forced_opacity.is_some() {
            let opacity = forced_opacity.unwrap_or(self.state.fill_alpha).clamp(0.0, 1.0);
            self.draw_group(&operations, &form_resources, matrix, bounds, opacity);
        } else {
            self.draw_operations(&operations, &form_resources, matrix, bounds);
        }
        self.forms.pop();
    }

    fn draw_group(
        &mut self,
        operations: &[Operation],
        resources: &Dict,
        matrix: Matrix,
        bounds: Option<geometry::Rect>,
        opacity: f32,
    ) {
        if opacity <= 0.0 {
            return;
        }
        let (width, height) = (self.canvas.pixmap.width(), self.canvas.pixmap.height());
        let Some(mut group_canvas) = Canvas::transparent(width, height) else { return };
        {
            let mut child = Interpreter::new(self.context, &mut group_canvas, self.device);
            child.forms = self.forms.clone();
            child.state.ctm = matrix.then(&self.state.ctm);
            child.state.fill = self.state.fill.clone();
            child.state.stroke = self.state.stroke.clone();
            child.state.line = self.state.line.clone();
            child.state.text = self.state.text.clone();
            child.base_ctm = child.state.ctm;
            if let Some(bounds) = bounds
                && let Some(rect) =
                    Rect::from_ltrb(bounds.x0 as f32, bounds.y0 as f32, bounds.x1 as f32, bounds.y1 as f32)
            {
                let path = PathBuilder::from_rect(rect);
                child.state.clip = child.canvas.clip(None, &path, FillRule::Winding, child.user_to_device());
            }
            child.run(operations, resources);
        }
        let clip = self.effective_clip();
        self.canvas.draw_image(&group_canvas.pixmap, false, opacity, Matrix::IDENTITY, clip.as_deref(), self.state.blend);
    }

    fn draw_operations(
        &mut self,
        operations: &[Operation],
        resources: &Dict,
        matrix: Matrix,
        bounds: Option<geometry::Rect>,
    ) {
        self.save();
        self.state.ctm = matrix.then(&self.state.ctm);
        if let Some(bounds) = bounds
            && let Some(rect) = Rect::from_ltrb(bounds.x0 as f32, bounds.y0 as f32, bounds.x1 as f32, bounds.y1 as f32)
        {
            let path = PathBuilder::from_rect(rect);
            self.state.clip =
                self.canvas.clip(self.state.clip.as_ref(), &path, FillRule::Winding, self.user_to_device());
        }
        let base_ctm = std::mem::replace(&mut self.base_ctm, self.state.ctm);
        self.run(operations, resources);
        self.base_ctm = base_ctm;
        self.restore();
    }
}
