use std::collections::{BTreeMap, BTreeSet};

use crate::content::{ContentWriter, PaintKind, PathSegment, PathStyle};
use crate::edit::{ContentPatch, EditTarget};
use crate::error::{Error, Result};
use crate::geometry::Matrix;
use crate::page_vectors::placed_vector::{DisplaySegment, PlacedVector};
use crate::page_vectors::svg_codec::ParsedSvg;
use crate::pages::{Page, PageId};
use crate::render::DisplaySpace;
use crate::store::{ObjectStore, Transaction};
use crate::syntax::{ObjId, Object};

#[derive(Clone, Debug, Default)]
pub struct VectorStylePatch {
    pub stroke_color: Option<Option<[f64; 3]>>,
    pub fill_color: Option<Option<[f64; 3]>>,
    pub line_width: Option<f64>,
    pub dash: Option<Vec<f64>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VectorOrder {
    Front,
    Back,
}

pub struct VectorEdit {
    patch: ContentPatch,
    prepended: Option<Vec<u8>>,
}

impl VectorEdit {
    pub fn apply(&self, transaction: &mut Transaction) -> Result<()> {
        let page_id = self.patch.page.id.0;
        let mut page =
            transaction.object(page_id)?.as_dict().cloned().ok_or_else(|| Error::new("page is not a dictionary"))?;
        let mut resources = self.patch.page.resources.clone();
        self.patch.apply(transaction, &mut page, &mut resources, &[])?;
        if let Some(prepended) = &self.prepended {
            let mut contents = page_content_ids(transaction, &page)?;
            let stream = Object::Stream(crate::syntax::Stream {
                dict: crate::syntax::Dict::new(),
                raw: std::rc::Rc::from(prepended.clone()),
            });
            contents.insert(0, transaction.allocate(stream));
            page.insert(
                "Contents",
                match contents.as_slice() {
                    [single] => Object::Ref(*single),
                    several => Object::Array(several.iter().map(|id| Object::Ref(*id)).collect()),
                },
            );
        }
        if resources != self.patch.page.resources {
            page.insert("Resources", Object::Dict(resources));
        }
        transaction.put(page_id, Object::Dict(page))
    }

    pub(crate) fn into_patch(self) -> ContentPatch {
        self.patch
    }

    pub fn deleting_many(page: Page, target: EditTarget, ordinals: Vec<usize>) -> VectorEdit {
        let replacements = ordinals.into_iter().map(|ordinal| (ordinal, Vec::new())).collect();
        VectorEdit { patch: ContentPatch { page, target, replacements, appended: None }, prepended: None }
    }

    pub fn plan_transform_across_pages(
        store: &ObjectStore,
        targets: &[(Page, Vec<usize>)],
        delta_display: Matrix,
    ) -> Result<(Vec<VectorEdit>, Vec<PageId>)> {
        plan_rewrite_across_pages(store, targets, |vector| {
            let local_segments = map_segments_via_display(vector, &delta_display)?;
            Ok(Some(write_styled_path(&local_segments, &vector.style)))
        })
    }

    pub fn plan_restyle_across_pages(
        store: &ObjectStore,
        targets: &[(Page, Vec<usize>)],
        style_patch: &VectorStylePatch,
    ) -> Result<(Vec<VectorEdit>, Vec<PageId>)> {
        plan_rewrite_across_pages(store, targets, |vector| {
            let Some(style) = merge_style(&vector.style, style_patch) else {
                return Ok(None);
            };
            Ok(Some(write_styled_path(&vector.segments, &style)))
        })
    }

    pub fn transformed(
        store: &ObjectStore,
        page: &Page,
        indices: &[usize],
        delta_display: Matrix,
    ) -> Result<Vec<VectorEdit>> {
        let (edits, _) = Self::plan_transform_across_pages(store, &[(page.clone(), indices.to_vec())], delta_display)?;
        Ok(edits)
    }

    pub fn restyled(
        store: &ObjectStore,
        page: &Page,
        indices: &[usize],
        style_patch: &VectorStylePatch,
    ) -> Result<Vec<VectorEdit>> {
        let (edits, _) = Self::plan_restyle_across_pages(store, &[(page.clone(), indices.to_vec())], style_patch)?;
        Ok(edits)
    }

    pub fn reshaped(
        store: &ObjectStore,
        page: &Page,
        index: usize,
        new_display_segments: &[DisplaySegment],
    ) -> Result<VectorEdit> {
        let vector = PlacedVector::nth(store, page, index)?;
        let to_local = vector.to_display.invert().ok_or_else(|| Error::unsupported("vector transform is degenerate"))?;
        let local_segments = display_to_local(new_display_segments, &to_local);
        let bytes = write_styled_path(&local_segments, &vector.style);
        let mut replacements: BTreeMap<usize, Vec<u8>> = BTreeMap::new();
        for &ordinal in &vector.ordinals {
            replacements.insert(ordinal, Vec::new());
        }
        replacements.insert(vector.paint_ordinal, bytes);
        let target = EditTarget::for_scope(store, page, vector.scope)?;
        Ok(VectorEdit {
            patch: ContentPatch {
                page: page.clone(),
                target,
                replacements: replacements.into_iter().collect(),
                appended: None,
            },
            prepended: None,
        })
    }

    pub fn inserted_svg(page: &Page, svg: &ParsedSvg, center: (f64, f64)) -> Result<VectorEdit> {
        let space = DisplaySpace::of(page)?;
        let display_to_user = space.display_to_user();
        let (page_w, page_h) = page.display_size();
        let fit = ((page_w * 0.6) / svg.width.max(1.0)).min((page_h * 0.6) / svg.height.max(1.0)).min(1.0);
        let (w, h) = (svg.width * fit, svg.height * fit);
        let place_display = Matrix::scale(fit, fit).then(&Matrix::translate(center.0 - w / 2.0, center.1 - h / 2.0));
        let to_user = place_display.then(&display_to_user);

        let mut header = ContentWriter::new();
        header.operation("q", &[]);
        header.operation("cm", &[to_user.a, to_user.b, to_user.c, to_user.d, to_user.e, to_user.f].map(Object::Real));
        let mut bytes = header.finish();
        for shape in &svg.shapes {
            let paint = match (shape.stroke_color.is_some(), shape.fill_color.is_some()) {
                (true, true) => PaintKind::FillStroke,
                (true, false) => PaintKind::Stroke,
                (false, true) => PaintKind::Fill,
                (false, false) => continue,
            };
            let style = PathStyle {
                paint,
                even_odd: shape.even_odd,
                closed: shape.closed,
                stroke_color: shape.stroke_color,
                fill_color: shape.fill_color,
                line_width: shape.line_width,
                dash: shape.dash.clone(),
                dash_phase: 0.0,
            };
            let local: Vec<PathSegment> = shape
                .segments
                .iter()
                .map(|segment| match *segment {
                    DisplaySegment::MoveTo { x, y } => PathSegment::MoveTo { x, y },
                    DisplaySegment::LineTo { x, y } => PathSegment::LineTo { x, y },
                    DisplaySegment::CubicTo { x1, y1, x2, y2, x, y } => {
                        PathSegment::CubicTo { x1, y1, x2, y2, x, y }
                    }
                    DisplaySegment::Close => PathSegment::Close,
                })
                .collect();
            bytes.extend_from_slice(&write_styled_path(&local, &style));
            bytes.push(b'\n');
        }
        bytes.extend_from_slice(b"Q\n");
        Ok(VectorEdit {
            patch: ContentPatch {
                page: page.clone(),
                target: EditTarget::PageContent,
                replacements: Vec::new(),
                appended: Some(bytes),
            },
            prepended: None,
        })
    }

    pub fn reordered(store: &ObjectStore, page: &Page, indices: &[usize], order: VectorOrder) -> Result<VectorEdit> {
        let all = PlacedVector::on_page(store, page)?;
        let selected: Vec<&PlacedVector> = indices.iter().filter_map(|&idx| all.get(idx)).collect();
        if selected.is_empty() {
            return Err(Error::new("no vectors selected"));
        }
        if selected.iter().any(|v| v.scope.is_some()) {
            return Err(Error::unsupported("reordering paths inside a form XObject is not supported yet"));
        }
        let user_to_display = DisplaySpace::of(page)?.user_to_display();
        let display_to_user = user_to_display.invert().ok_or_else(|| Error::unsupported("page transform is degenerate"))?;

        let mut replacements: BTreeMap<usize, Vec<u8>> = BTreeMap::new();
        let mut emitted = Vec::new();
        for vector in selected {
            for &ordinal in &vector.ordinals {
                replacements.insert(ordinal, Vec::new());
            }
            let local_to_user = vector.to_display.then(&display_to_user);
            let mut writer = ContentWriter::new();
            writer.operation("q", &[]);
            writer.operation(
                "cm",
                &[local_to_user.a, local_to_user.b, local_to_user.c, local_to_user.d, local_to_user.e, local_to_user.f]
                    .map(Object::Real),
            );
            emitted.extend_from_slice(&writer.finish());
            emitted.extend_from_slice(&write_styled_path(&vector.segments, &vector.style));
            emitted.extend_from_slice(b"\nQ\n");
        }
        match order {
            VectorOrder::Front => Ok(VectorEdit {
                patch: ContentPatch {
                    page: page.clone(),
                    target: EditTarget::PageContent,
                    replacements: replacements.into_iter().collect(),
                    appended: Some(emitted),
                },
                prepended: None,
            }),
            VectorOrder::Back => Ok(VectorEdit {
                patch: ContentPatch {
                    page: page.clone(),
                    target: EditTarget::PageContent,
                    replacements: replacements.into_iter().collect(),
                    appended: None,
                },
                prepended: Some(emitted),
            }),
        }
    }

    pub fn plan_delete_across_pages(
        store: &ObjectStore,
        targets: &[(Page, Vec<usize>)],
    ) -> Result<(Vec<VectorEdit>, Vec<PageId>)> {
        let mut form_total: BTreeMap<(ObjId, usize), usize> = BTreeMap::new();
        let mut form_matched: BTreeMap<(ObjId, usize), usize> = BTreeMap::new();
        let mut page_edits: BTreeMap<PageId, (Page, BTreeSet<usize>)> = BTreeMap::new();
        let mut form_pages: BTreeMap<(ObjId, usize), Vec<Page>> = BTreeMap::new();
        let mut dirty = BTreeSet::new();

        let target_map: BTreeMap<PageId, &Vec<usize>> = targets.iter().map(|(page, idxs)| (page.id, idxs)).collect();
        for current in crate::pages::PageTree::new(store).pages()? {
            let vectors = PlacedVector::on_page(store, &current)?;
            let mut seen_form_ordinals = BTreeSet::new();
            for vector in &vectors {
                if let Some(form_id) = vector.scope {
                    for &ordinal in &vector.ordinals {
                        seen_form_ordinals.insert((form_id, ordinal));
                    }
                }
            }
            for key in seen_form_ordinals {
                *form_total.entry(key).or_default() += 1;
            }
            let Some(indices) = target_map.get(&current.id) else { continue };
            let mut matched_any = false;
            for &index in *indices {
                let Some(vector) = vectors.get(index) else { continue };
                matched_any = true;
                match vector.scope {
                    None => {
                        page_edits
                            .entry(current.id)
                            .or_insert_with(|| (current.clone(), BTreeSet::new()))
                            .1
                            .extend(vector.ordinals.iter().copied());
                    }
                    Some(form_id) => {
                        for &ordinal in &vector.ordinals {
                            *form_matched.entry((form_id, ordinal)).or_default() += 1;
                            form_pages.entry((form_id, ordinal)).or_default().push(current.clone());
                        }
                    }
                }
            }
            if matched_any {
                dirty.insert(current.id);
            }
        }

        let mut partial_forms = BTreeSet::new();
        for ((form_id, ordinal), matched_count) in &form_matched {
            let total_count = form_total.get(&(*form_id, *ordinal)).copied().unwrap_or(0);
            if *matched_count < total_count {
                partial_forms.insert(*form_id);
            }
        }

        let mut shared_forms: BTreeMap<ObjId, (Page, BTreeSet<usize>)> = BTreeMap::new();
        let mut copied_forms: BTreeMap<(PageId, ObjId), (Page, EditTarget, BTreeSet<usize>)> = BTreeMap::new();
        for ((form_id, ordinal), _) in form_matched {
            let pages = form_pages.remove(&(form_id, ordinal)).unwrap_or_default();
            if !partial_forms.contains(&form_id) {
                if let Some(sample) = pages.first() {
                    shared_forms
                        .entry(form_id)
                        .or_insert_with(|| (sample.clone(), BTreeSet::new()))
                        .1
                        .insert(ordinal);
                }
            } else {
                for page in pages {
                    let target = EditTarget::for_scope(store, &page, Some(form_id))?;
                    copied_forms
                        .entry((page.id, form_id))
                        .or_insert_with(|| (page, target, BTreeSet::new()))
                        .2
                        .insert(ordinal);
                }
            }
        }

        let mut edits = Vec::new();
        for (_, (page, ordinals)) in page_edits {
            edits.push(VectorEdit::deleting_many(page, EditTarget::PageContent, ordinals.into_iter().collect()));
        }
        for (form_id, (sample, ordinals)) in shared_forms {
            edits.push(VectorEdit::deleting_many(
                sample,
                EditTarget::Form { id: form_id, copy_as: None },
                ordinals.into_iter().collect(),
            ));
        }
        for (_, (page, target, ordinals)) in copied_forms {
            edits.push(VectorEdit::deleting_many(page, target, ordinals.into_iter().collect()));
        }
        Ok((edits, dirty.into_iter().collect()))
    }
}

fn plan_rewrite_across_pages(
    store: &ObjectStore,
    targets: &[(Page, Vec<usize>)],
    rewrite: impl Fn(&PlacedVector) -> Result<Option<Vec<u8>>>,
) -> Result<(Vec<VectorEdit>, Vec<PageId>)> {
    let mut form_total: BTreeMap<(ObjId, usize), usize> = BTreeMap::new();
    let mut form_matched: BTreeMap<(ObjId, usize), usize> = BTreeMap::new();
    let mut page_edits: BTreeMap<PageId, (Page, BTreeMap<usize, Vec<u8>>)> = BTreeMap::new();
    let mut form_edits: BTreeMap<(ObjId, usize), Vec<(Page, Vec<u8>)>> = BTreeMap::new();
    let mut dirty = BTreeSet::new();

    let target_map: BTreeMap<PageId, &Vec<usize>> = targets.iter().map(|(page, idxs)| (page.id, idxs)).collect();
    for current in crate::pages::PageTree::new(store).pages()? {
        let vectors = PlacedVector::on_page(store, &current)?;
        let mut seen_form_ordinals = BTreeSet::new();
        for vector in &vectors {
            if let Some(form_id) = vector.scope {
                for &ordinal in &vector.ordinals {
                    seen_form_ordinals.insert((form_id, ordinal));
                }
            }
        }
        for key in seen_form_ordinals {
            *form_total.entry(key).or_default() += 1;
        }
        let Some(indices) = target_map.get(&current.id) else { continue };
        let mut matched_any = false;
        for &index in *indices {
            let Some(vector) = vectors.get(index) else { continue };
            let Some(bytes) = rewrite(vector)? else { continue };
            matched_any = true;
            match vector.scope {
                None => {
                    let map = &mut page_edits.entry(current.id).or_insert_with(|| (current.clone(), BTreeMap::new())).1;
                    for &ordinal in &vector.ordinals {
                        map.entry(ordinal).or_default();
                    }
                    map.insert(vector.paint_ordinal, bytes);
                }
                Some(form_id) => {
                    for &ordinal in &vector.ordinals {
                        let replacement = if ordinal == vector.paint_ordinal { bytes.clone() } else { Vec::new() };
                        *form_matched.entry((form_id, ordinal)).or_default() += 1;
                        form_edits.entry((form_id, ordinal)).or_default().push((current.clone(), replacement));
                    }
                }
            }
        }
        if matched_any {
            dirty.insert(current.id);
        }
    }

    let mut partial_forms = BTreeSet::new();
    for ((form_id, ordinal), matched_count) in &form_matched {
        let total_count = form_total.get(&(*form_id, *ordinal)).copied().unwrap_or(0);
        if *matched_count < total_count {
            partial_forms.insert(*form_id);
        }
    }

    let mut shared_forms: BTreeMap<ObjId, (Page, BTreeMap<usize, Vec<u8>>)> = BTreeMap::new();
    let mut copied_forms: BTreeMap<(PageId, ObjId), (Page, EditTarget, BTreeMap<usize, Vec<u8>>)> = BTreeMap::new();
    for ((form_id, ordinal), entries) in form_edits {
        if !partial_forms.contains(&form_id)
            && let Some((sample, first_bytes)) = entries.first()
            && entries.iter().all(|(_, bytes)| bytes == first_bytes)
        {
            shared_forms
                .entry(form_id)
                .or_insert_with(|| (sample.clone(), BTreeMap::new()))
                .1
                .insert(ordinal, first_bytes.clone());
            continue;
        }
        for (page, bytes) in entries {
            let target = EditTarget::for_scope(store, &page, Some(form_id))?;
            copied_forms
                .entry((page.id, form_id))
                .or_insert_with(|| (page, target, BTreeMap::new()))
                .2
                .insert(ordinal, bytes);
        }
    }

    let mut edits = Vec::new();
    for (_, (page, replacements)) in page_edits {
        edits.push(VectorEdit {
            patch: ContentPatch {
                page,
                target: EditTarget::PageContent,
                replacements: replacements.into_iter().collect(),
                appended: None,
            },
            prepended: None,
        });
    }
    for (form_id, (sample, replacements)) in shared_forms {
        edits.push(VectorEdit {
            patch: ContentPatch {
                page: sample,
                target: EditTarget::Form { id: form_id, copy_as: None },
                replacements: replacements.into_iter().collect(),
                appended: None,
            },
            prepended: None,
        });
    }
    for (_, (page, target, replacements)) in copied_forms {
        edits.push(VectorEdit {
            patch: ContentPatch {
                page,
                target,
                replacements: replacements.into_iter().collect(),
                appended: None,
            },
            prepended: None,
        });
    }
    Ok((edits, dirty.into_iter().collect()))
}

fn page_content_ids(transaction: &Transaction, page: &crate::syntax::Dict) -> Result<Vec<ObjId>> {
    Ok(match page.get("Contents") {
        Some(Object::Ref(id)) => match &*transaction.object(*id)? {
            Object::Array(items) => items.iter().filter_map(Object::as_reference).collect(),
            _ => vec![*id],
        },
        Some(Object::Array(items)) => items.iter().filter_map(Object::as_reference).collect(),
        _ => Vec::new(),
    })
}

/// Only apply stroke properties to shapes that already have a stroke,
/// and fill properties to shapes that already have a fill.
fn merge_style(base: &PathStyle, patch: &VectorStylePatch) -> Option<PathStyle> {
    let has_stroke = matches!(base.paint, PaintKind::Stroke | PaintKind::FillStroke);
    let has_fill = matches!(base.paint, PaintKind::Fill | PaintKind::FillStroke);
    let mut next = base.clone();
    let mut changed = false;

    if has_stroke {
        if let Some(stroke_color) = patch.stroke_color {
            if stroke_color.is_some() || has_fill {
                next.stroke_color = stroke_color;
                changed = true;
            }
        }
        if let Some(line_width) = patch.line_width {
            next.line_width = line_width.max(0.1);
            changed = true;
        }
        if let Some(dash) = &patch.dash {
            next.dash = dash.clone();
            next.dash_phase = 0.0;
            changed = true;
        }
    }

    if has_fill {
        if let Some(fill_color) = patch.fill_color {
            if fill_color.is_some() || next.stroke_color.is_some() {
                next.fill_color = fill_color;
                changed = true;
            }
        }
    }

    if !changed {
        return None;
    }

    let next_has_stroke = has_stroke && next.stroke_color.is_some();
    let next_has_fill = has_fill && next.fill_color.is_some();
    next.paint = match (next_has_stroke, next_has_fill) {
        (true, true) => PaintKind::FillStroke,
        (true, false) => PaintKind::Stroke,
        (false, true) => PaintKind::Fill,
        (false, false) => base.paint,
    };
    Some(next)
}

fn map_segments_via_display(vector: &PlacedVector, delta_display: &Matrix) -> Result<Vec<PathSegment>> {
    let to_local = vector.to_display.invert().ok_or_else(|| Error::unsupported("vector transform is degenerate"))?;
    let transform = |x: f64, y: f64| {
        let (dx, dy) = vector.to_display.apply(x, y);
        let (nx, ny) = delta_display.apply(dx, dy);
        to_local.apply(nx, ny)
    };
    let mut out = Vec::with_capacity(vector.segments.len());
    for segment in &vector.segments {
        match *segment {
            PathSegment::MoveTo { x, y } => {
                let (x, y) = transform(x, y);
                out.push(PathSegment::MoveTo { x, y });
            }
            PathSegment::LineTo { x, y } => {
                let (x, y) = transform(x, y);
                out.push(PathSegment::LineTo { x, y });
            }
            PathSegment::CubicTo { x1, y1, x2, y2, x, y } => {
                let (x1, y1) = transform(x1, y1);
                let (x2, y2) = transform(x2, y2);
                let (x, y) = transform(x, y);
                out.push(PathSegment::CubicTo { x1, y1, x2, y2, x, y });
            }
            PathSegment::Rect { x, y, width, height } => {
                let c0 = transform(x, y);
                let c1 = transform(x + width, y);
                let c2 = transform(x + width, y + height);
                let c3 = transform(x, y + height);
                out.push(PathSegment::MoveTo { x: c0.0, y: c0.1 });
                out.push(PathSegment::LineTo { x: c1.0, y: c1.1 });
                out.push(PathSegment::LineTo { x: c2.0, y: c2.1 });
                out.push(PathSegment::LineTo { x: c3.0, y: c3.1 });
                out.push(PathSegment::Close);
            }
            PathSegment::Close => out.push(PathSegment::Close),
        }
    }
    Ok(out)
}

fn display_to_local(segments: &[DisplaySegment], to_local: &Matrix) -> Vec<PathSegment> {
    segments
        .iter()
        .map(|segment| match *segment {
            DisplaySegment::MoveTo { x, y } => {
                let (x, y) = to_local.apply(x, y);
                PathSegment::MoveTo { x, y }
            }
            DisplaySegment::LineTo { x, y } => {
                let (x, y) = to_local.apply(x, y);
                PathSegment::LineTo { x, y }
            }
            DisplaySegment::CubicTo { x1, y1, x2, y2, x, y } => {
                let (x1, y1) = to_local.apply(x1, y1);
                let (x2, y2) = to_local.apply(x2, y2);
                let (x, y) = to_local.apply(x, y);
                PathSegment::CubicTo { x1, y1, x2, y2, x, y }
            }
            DisplaySegment::Close => PathSegment::Close,
        })
        .collect()
}

fn write_styled_path(segments: &[PathSegment], style: &PathStyle) -> Vec<u8> {
    let mut writer = ContentWriter::new();
    writer.operation("q", &[]);
    if let Some([r, g, b]) = style.stroke_color
        && matches!(style.paint, PaintKind::Stroke | PaintKind::FillStroke)
    {
        writer.operation("RG", &[Object::Real(r), Object::Real(g), Object::Real(b)]);
    }
    if let Some([r, g, b]) = style.fill_color
        && matches!(style.paint, PaintKind::Fill | PaintKind::FillStroke)
    {
        writer.operation("rg", &[Object::Real(r), Object::Real(g), Object::Real(b)]);
    }
    if matches!(style.paint, PaintKind::Stroke | PaintKind::FillStroke) {
        writer.operation("w", &[Object::Real(style.line_width)]);
        let dash = Object::Array(style.dash.iter().copied().map(Object::Real).collect());
        writer.operation("d", &[dash, Object::Real(style.dash_phase)]);
    }
    for segment in segments {
        match *segment {
            PathSegment::MoveTo { x, y } => {
                writer.operation("m", &[Object::Real(x), Object::Real(y)]);
            }
            PathSegment::LineTo { x, y } => {
                writer.operation("l", &[Object::Real(x), Object::Real(y)]);
            }
            PathSegment::CubicTo { x1, y1, x2, y2, x, y } => {
                writer.operation("c", &[x1, y1, x2, y2, x, y].map(Object::Real));
            }
            PathSegment::Rect { x, y, width, height } => {
                writer.operation("re", &[x, y, width, height].map(Object::Real));
            }
            PathSegment::Close => {
                writer.operation("h", &[]);
            }
        }
    }
    let paint_op = match (style.paint, style.even_odd, style.closed) {
        (PaintKind::Stroke, _, true) => "s",
        (PaintKind::Stroke, _, false) => "S",
        (PaintKind::Fill, true, _) => "f*",
        (PaintKind::Fill, false, _) => "f",
        (PaintKind::FillStroke, true, true) => "b*",
        (PaintKind::FillStroke, true, false) => "B*",
        (PaintKind::FillStroke, false, true) => "b",
        (PaintKind::FillStroke, false, false) => "B",
    };
    writer.operation(paint_op, &[]);
    writer.operation("Q", &[]);
    writer.finish()
}
