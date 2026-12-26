use crate::content::{ContentStream, ContentWriter, Operation, bind_xobject};
use crate::edit::{ContentPatch, EditTarget};
use crate::error::{Error, Result};
use crate::geometry::Matrix;
use crate::image::ImageStreams;
use crate::page_images::{ImageFile, ImageFrame, PlacedImage};
use crate::pages::Page;
use crate::render::DisplaySpace;
use crate::store::{ObjectStore, Transaction};
use crate::syntax::{Dict, Name, ObjId, Object};

pub(crate) struct AddedImage {
    pub scope: Option<ObjId>,
    pub name: Name,
    pub streams: ImageStreams,
}

pub struct ImageEdit {
    patch: ContentPatch,
    added: Option<AddedImage>,
    form_matrix: Option<Matrix>,
}

impl ImageEdit {
    pub fn moved(store: &ObjectStore, page: &Page, index: usize, frame: &ImageFrame) -> Result<ImageEdit> {
        let placed = PlacedImage::nth(store, page, index)?;
        let space = DisplaySpace::of(page)?;
        let shown = frame.moved(&placed.matrix.then(&space.user_to_display())).ok_or_else(without_area)?;
        let step = shown.then(&space.display_to_user()).then(&placed.matrix.invert().ok_or_else(without_area)?);
        let content = placed.content(store, page)?;
        let position = position_of(&content, placed.ordinal)?;
        // If this image is the sole drawn object inside a Form XObject that has a /BBox clip,
        // move the Form's /Matrix so the /BBox, any inner W/W* clip, and the image all move together.
        if let Some(form_id) = placed.scope
            && let Some(new_matrix) = form_bbox_move(store, form_id, &content.operations, position, &step)
        {
            return ImageEdit::patching_with_form_matrix(store, page, &placed, Vec::new(), None, Some(new_matrix));
        }
        let replacement = if let Some(rep) = clip_block_move(&content.operations, position, &step) {
            rep
        } else {
            match transform_around(&content.operations, position) {
                Some((ordinal, own)) => (ordinal, transform(&step.then(&own))),
                None => (placed.ordinal, wrapped(&step, raw(&content, &content.operations[position]))),
            }
        };
        ImageEdit::patching(store, page, &placed, vec![replacement], None)
    }

    pub fn moved_by(store: &ObjectStore, page: &Page, index: usize, dx: f64, dy: f64) -> Result<ImageEdit> {
        let placed = PlacedImage::nth(store, page, index)?;
        let frame = ImageFrame { x: placed.frame.x + dx, y: placed.frame.y + dy, ..placed.frame };
        Self::moved(store, page, index, &frame)
    }

    pub(crate) fn into_patch(self) -> ContentPatch {
        self.patch
    }

    pub(crate) fn into_patch_and_matrix(self) -> (ContentPatch, Option<Matrix>) {
        (self.patch, self.form_matrix)
    }

    pub fn deleted(store: &ObjectStore, page: &Page, index: usize) -> Result<ImageEdit> {
        let placed = PlacedImage::nth(store, page, index)?;
        ImageEdit::patching(store, page, &placed, vec![(placed.ordinal, Vec::new())], None)
    }

    pub fn deleting_many(page: Page, target: EditTarget, ordinals: Vec<usize>) -> ImageEdit {
        let replacements = ordinals.into_iter().map(|ordinal| (ordinal, Vec::new())).collect();
        ImageEdit { patch: ContentPatch { page, target, replacements, appended: None }, added: None, form_matrix: None }
    }

    pub fn replaced(store: &ObjectStore, page: &Page, index: usize, file: ImageFile) -> Result<ImageEdit> {
        let placed = PlacedImage::nth(store, page, index)?;
        let name = free_name(store, &placed.resources)?;
        Self::replaced_with_name(store, page, index, file, name)
    }

    pub fn replaced_with_name(
        store: &ObjectStore,
        page: &Page,
        index: usize,
        file: ImageFile,
        name: Name,
    ) -> Result<ImageEdit> {
        let placed = PlacedImage::nth(store, page, index)?;
        let drawing = Self::replacement_drawing(page, &placed, file.aspect(), file.orientation, &name)?;
        let added = AddedImage { scope: placed.scope, name, streams: file.streams };
        ImageEdit::patching(store, page, &placed, vec![(placed.ordinal, drawing)], Some(added))
    }

    pub(crate) fn replacement_drawing(
        page: &Page,
        placed: &PlacedImage,
        aspect: f64,
        orientation: Matrix,
        name: &Name,
    ) -> Result<Vec<u8>> {
        let shown = placed.frame.width / placed.frame.height.max(f64::EPSILON);
        let fitted = if aspect < shown {
            let width = aspect / shown;
            Matrix::new(width, 0.0, 0.0, 1.0, (1.0 - width) / 2.0, 0.0)
        } else {
            let height = shown / aspect;
            Matrix::new(1.0, 0.0, 0.0, height, 0.0, (1.0 - height) / 2.0)
        };
        let placement = orientation
            .then(&fitted)
            .then(&placed.frame.mapping())
            .then(&DisplaySpace::of(page)?.display_to_user())
            .then(&placed.matrix.invert().ok_or_else(without_area)?);
        Ok(drawn(&placement, name))
    }

    pub fn inserted(store: &ObjectStore, page: &Page, file: ImageFile, frame: &ImageFrame) -> Result<ImageEdit> {
        let name = free_name(store, &page.resources)?;
        let placement = file.orientation.then(&frame.mapping()).then(&DisplaySpace::of(page)?.display_to_user());
        let patch = ContentPatch {
            page: page.clone(),
            target: EditTarget::PageContent,
            replacements: Vec::new(),
            appended: Some(drawn(&placement, &name)),
        };
        Ok(ImageEdit { patch, added: Some(AddedImage { scope: None, name, streams: file.streams }), form_matrix: None })
    }

    fn patching(
        store: &ObjectStore,
        page: &Page,
        placed: &PlacedImage,
        replacements: Vec<(usize, Vec<u8>)>,
        added: Option<AddedImage>,
    ) -> Result<ImageEdit> {
        ImageEdit::patching_with_form_matrix(store, page, placed, replacements, added, None)
    }

    fn patching_with_form_matrix(
        store: &ObjectStore,
        page: &Page,
        placed: &PlacedImage,
        replacements: Vec<(usize, Vec<u8>)>,
        added: Option<AddedImage>,
        form_matrix: Option<Matrix>,
    ) -> Result<ImageEdit> {
        let target = EditTarget::for_scope(store, page, placed.scope)?;
        Ok(ImageEdit {
            patch: ContentPatch { page: page.clone(), target, replacements, appended: None },
            added,
            form_matrix,
        })
    }

    pub fn apply(&self, transaction: &mut Transaction) -> Result<()> {
        let page_id = self.patch.page.id.0;
        let mut page =
            transaction.object(page_id)?.as_dict().cloned().ok_or_else(|| Error::new("page is not a dictionary"))?;
        let mut resources = self.patch.page.resources.clone();
        if let Some(added) = &self.added {
            let image = added.streams.allocate_shared(transaction);
            bind_xobject(transaction, &mut resources, added.scope, &added.name, image)?;
        }
        self.patch.apply_with_form_matrix(transaction, &mut page, &mut resources, &[], self.form_matrix)?;
        if resources != self.patch.page.resources {
            page.insert("Resources", Object::Dict(resources));
        }
        transaction.put(page_id, Object::Dict(page))
    }
}

fn without_area() -> Error {
    Error::unsupported("the image is drawn without area")
}

fn position_of(content: &ContentStream, ordinal: usize) -> Result<usize> {
    content
        .operations
        .iter()
        .position(|operation| operation.ordinal == ordinal)
        .ok_or_else(|| Error::new("the image's operation is gone"))
}

/// When a Form XObject has a `/BBox` and draws only this single image, update the Form's `/Matrix`
/// so the `/BBox`, any inner `W`/`W*` clip, and the image all move together without clipping.
fn form_bbox_move(
    store: &ObjectStore,
    form_id: ObjId,
    operations: &[Operation],
    position: usize,
    step: &Matrix,
) -> Option<Matrix> {
    let form_obj = store.object(form_id).ok()?;
    let stream = form_obj.as_stream()?;
    stream.dict.get("BBox")?;
    // Ensure the entire Form XObject draws nothing besides this single image.
    for (idx, op) in operations.iter().enumerate() {
        if idx == position {
            continue;
        }
        match op.operator.as_str() {
            "Do" | "BI" | "sh" | "Tj" | "TJ" | "'" | "\"" | "S" | "s" | "f" | "F" | "f*" | "B" | "B*" | "b" | "b*" => {
                return None;
            }
            _ => {}
        }
    }
    let old_matrix = stream.dict.get("Matrix").and_then(Matrix::from_object).unwrap_or(Matrix::IDENTITY);
    let mut stack = Vec::new();
    let mut inner_ctm = Matrix::IDENTITY;
    for (idx, op) in operations.iter().enumerate() {
        if idx == position {
            break;
        }
        match op.operator.as_str() {
            "q" => stack.push(inner_ctm),
            "Q" => inner_ctm = stack.pop().unwrap_or(Matrix::IDENTITY),
            "cm" => {
                let numbers: Vec<f64> = op.operands.iter().filter_map(Object::as_number).collect();
                if let Some(m) = Matrix::from_numbers(&numbers) {
                    inner_ctm = m.then(&inner_ctm);
                }
            }
            _ => {}
        }
    }
    let inner_inv = inner_ctm.invert()?;
    Some(inner_inv.then(step).then(&inner_ctm).then(&old_matrix))
}

/// If an image is wrapped inside one or more `q ... Q` blocks that apply a clipping path (`W`/`W*`)
/// and contain NO other painted content, transform the outermost such exclusive clip block so the
/// image and its crop/mask move and scale together instead of getting sliced off by a stationary clip.
fn clip_block_move(operations: &[Operation], position: usize, step: &Matrix) -> Option<(usize, Vec<u8>)> {
    // Collect enclosing (q_pos, end_q_pos) pairs from innermost to outermost.
    let mut open_stack: Vec<usize> = Vec::new();
    let mut enclosing: Vec<(usize, usize)> = Vec::new();
    for (idx, op) in operations.iter().enumerate() {
        match op.operator.as_str() {
            "q" => open_stack.push(idx),
            "Q" => {
                if let Some(open) = open_stack.pop()
                    && open < position
                    && position < idx
                {
                    enclosing.push((open, idx));
                }
            }
            _ => {}
        }
    }

    let mut chosen: Option<(usize, Option<(usize, Matrix)>, Matrix)> = None;
    for (open, close) in enclosing {
        if !block_is_exclusive_to_image(operations, open, close, position) {
            break;
        }
        let Some((existing_cm, local_after, clips_image)) = analyze_clip_block(operations, open, close, position)
        else {
            break;
        };
        if !clips_image {
            continue;
        }
        let Some(local_inv) = local_after.invert() else {
            continue;
        };
        let delta_local = local_inv.then(step).then(&local_after);
        chosen = Some((open, existing_cm, delta_local));
    }

    let (open, existing_cm, delta_local) = chosen?;
    match existing_cm {
        Some((cm_ordinal, old_cm)) => Some((cm_ordinal, transform(&delta_local.then(&old_cm)))),
        None => {
            let mut bytes = ContentWriter::new();
            bytes.operation("q", &[]).operation("cm", &matrix_operands(&delta_local));
            Some((operations[open].ordinal, bytes.finish()))
        }
    }
}

fn block_is_exclusive_to_image(operations: &[Operation], open: usize, close: usize, position: usize) -> bool {
    for (idx, op) in operations.iter().enumerate().take(close).skip(open + 1) {
        if idx == position {
            continue;
        }
        match op.operator.as_str() {
            "Do" | "BI" | "sh" | "Tj" | "TJ" | "'" | "\"" | "S" | "s" | "f" | "F" | "f*" | "B" | "B*" | "b" | "b*" => {
                return false;
            }
            _ => {}
        }
    }
    true
}

/// Returns `(existing_cm_after_q, local_cm_after_existing_cm_to_image, clip_active_at_image)`.
fn analyze_clip_block(
    operations: &[Operation],
    open: usize,
    close: usize,
    position: usize,
) -> Option<(Option<(usize, Matrix)>, Matrix, bool)> {
    let first_inside = operations.get(open + 1)?;
    let existing_cm = if first_inside.is("cm") {
        let numbers: Vec<f64> = first_inside.operands.iter().filter_map(Object::as_number).collect();
        Some((first_inside.ordinal, Matrix::from_numbers(&numbers)?))
    } else {
        None
    };

    let start_idx = if existing_cm.is_some() { open + 2 } else { open + 1 };
    let mut stack: Vec<(Matrix, bool)> = Vec::new();
    let mut ctm = Matrix::IDENTITY;
    let mut clipped = false;
    let mut pending_clip = false;

    for (idx, op) in operations.iter().enumerate().take(close).skip(start_idx) {
        if idx == position {
            return Some((existing_cm, ctm, clipped));
        }
        match op.operator.as_str() {
            "q" => stack.push((ctm, clipped)),
            "Q" => {
                if let Some((saved_ctm, saved_clip)) = stack.pop() {
                    ctm = saved_ctm;
                    clipped = saved_clip;
                    pending_clip = false;
                }
            }
            "cm" => {
                let numbers: Vec<f64> = op.operands.iter().filter_map(Object::as_number).collect();
                if let Some(step) = Matrix::from_numbers(&numbers) {
                    ctm = step.then(&ctm);
                }
            }
            "W" | "W*" => pending_clip = true,
            "n" => {
                if pending_clip {
                    clipped = true;
                    pending_clip = false;
                }
            }
            _ => {}
        }
    }
    None
}

fn transform_around(operations: &[Operation], position: usize) -> Option<(usize, Matrix)> {
    let before = operations.get(position.checked_sub(2)?..position)?;
    let after = operations.get(position + 1)?;
    let [save, cm] = before else { return None };
    if !save.is("q") || !cm.is("cm") || !after.is("Q") {
        return None;
    }
    let numbers: Vec<f64> = cm.operands.iter().filter_map(Object::as_number).collect();
    Some((cm.ordinal, Matrix::from_numbers(&numbers)?))
}

fn raw<'c>(content: &'c ContentStream, operation: &Operation) -> &'c [u8] {
    &content.segments[operation.segment].data[operation.span.clone()]
}

fn matrix_operands(matrix: &Matrix) -> [Object; 6] {
    [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f].map(Object::Real)
}

fn transform(matrix: &Matrix) -> Vec<u8> {
    let mut writer = ContentWriter::new();
    writer.operation("cm", &matrix_operands(matrix));
    writer.finish()
}

fn wrapped(matrix: &Matrix, drawing: &[u8]) -> Vec<u8> {
    let mut writer = ContentWriter::new();
    writer.operation("q", &[]).operation("cm", &matrix_operands(matrix));
    let mut bytes = writer.finish();
    bytes.extend_from_slice(drawing);
    bytes.extend_from_slice(b"\nQ\n");
    bytes
}

fn drawn(matrix: &Matrix, name: &Name) -> Vec<u8> {
    let mut writer = ContentWriter::new();
    writer
        .operation("q", &[])
        .operation("cm", &matrix_operands(matrix))
        .operation("Do", &[Object::Name(name.clone())])
        .operation("Q", &[]);
    writer.finish()
}

pub(crate) fn free_name(store: &ObjectStore, resources: &Dict) -> Result<Name> {
    let xobjects = match resources.get("XObject") {
        Some(xobjects) => store.resolve(xobjects)?.as_dict().cloned().unwrap_or_default(),
        None => Dict::new(),
    };
    Ok((0..)
        .map(|index| Name::new(format!("TfImage{index}")))
        .find(|name| xobjects.get_name(name).is_none())
        .unwrap_or_else(|| Name::from("TfImage")))
}
