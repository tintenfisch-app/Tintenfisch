use std::collections::{BTreeMap, BTreeSet};

use crate::content::bind_xobject;
use crate::crypt::EditRight;
use crate::document::Document;
use crate::edit::{ContentPatch, EditTarget};
use crate::error::Result;
use crate::page_images::{ImageEdit, ImageFile, ImageFrame, PlacedImage};
use crate::page_vectors::{VectorMatchScope, same_edge_position};
use crate::pages::{Page, PageId, PageTree};
use crate::syntax::{ObjId, Object};

const FIT_SHARE: f64 = 0.8;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ImageMatch {
    pub page: PageId,
    pub index: usize,
}

impl Document {
    pub fn images(&self, page: PageId) -> Result<Vec<ImageFrame>> {
        let page = self.page(page)?;
        Ok(PlacedImage::on_page(&self.store, &page)?.into_iter().map(|placed| placed.frame).collect())
    }

    pub fn matching_images(&self, page: PageId, index: usize) -> Result<Vec<ImageMatch>> {
        self.matching_images_with_options(page, index, VectorMatchScope::Anywhere, 4.0, None)
    }

    pub fn matching_images_with_options(
        &self,
        page: PageId,
        index: usize,
        scope: VectorMatchScope,
        position_tolerance: f64,
        page_ids: Option<&[PageId]>,
    ) -> Result<Vec<ImageMatch>> {
        let target_page = self.page(page)?;
        let target = PlacedImage::nth(&self.store, &target_page, index)?;
        let source_size = target_page.display_size();
        let allowed: Option<BTreeSet<PageId>> = page_ids.map(|ids| ids.iter().copied().collect());
        let mut matches = Vec::new();
        for current in PageTree::new(&self.store).pages()? {
            if let Some(allowed) = &allowed
                && !allowed.contains(&current.id)
            {
                continue;
            }
            let target_size = current.display_size();
            let images = PlacedImage::on_page(&self.store, &current)?;
            for (found_index, placed) in images.iter().enumerate() {
                if !target.same_source(&self.store, placed) {
                    continue;
                }
                if scope == VectorMatchScope::SamePosition
                    && !same_edge_position(&target.frame, source_size, &placed.frame, target_size, position_tolerance)
                {
                    continue;
                }
                matches.push(ImageMatch { page: current.id, index: found_index });
            }
        }
        Ok(matches)
    }

    pub fn delete_images_many(&mut self, targets: &[ImageMatch]) -> Result<Vec<PageId>> {
        if targets.is_empty() {
            return Ok(Vec::new());
        }
        self.require(EditRight::ModifyContent)?;
        let (patches, dirty) = self.plan_delete_images_many(targets)?;
        if patches.is_empty() {
            return Ok(Vec::new());
        }
        let wrapped = patches.into_iter().map(|patch| (patch, Vec::new(), None)).collect();
        self.store.transact("Delete selected images", "", |transaction| {
            crate::document::document_objects::apply_merged_patches(wrapped, transaction)
        })?;
        Ok(dirty)
    }

    pub fn move_images_many(&mut self, targets: &[ImageMatch], dx: f64, dy: f64) -> Result<Vec<PageId>> {
        if targets.is_empty() || (dx.abs() < 1e-9 && dy.abs() < 1e-9) {
            return Ok(Vec::new());
        }
        self.require(EditRight::ModifyContent)?;
        let (patches, dirty) = self.plan_move_images_many(targets, dx, dy)?;
        if patches.is_empty() {
            return Ok(Vec::new());
        }
        let wrapped = patches.into_iter().map(|(patch, form_matrix)| (patch, Vec::new(), form_matrix)).collect();
        self.store.transact("Move selected images", "", |transaction| {
            crate::document::document_objects::apply_merged_patches(wrapped, transaction)
        })?;
        Ok(dirty)
    }

    pub fn replace_images_many(&mut self, targets: &[ImageMatch], data: &[u8]) -> Result<Vec<PageId>> {
        if targets.is_empty() {
            return Ok(Vec::new());
        }
        self.require(EditRight::ModifyContent)?;
        let mut by_page: BTreeMap<PageId, BTreeSet<usize>> = BTreeMap::new();
        for target in targets {
            by_page.entry(target.page).or_default().insert(target.index);
        }

        // Decode & compress image bytes once and share a single Image XObject across all occurrences.
        let shared_file = ImageFile::read(data)?;
        let shared_aspect = shared_file.aspect();
        let shared_orientation = shared_file.orientation;
        let shared_streams = shared_file.streams;

        type BucketReps = BTreeMap<usize, Vec<u8>>;
        let mut page_buckets: BTreeMap<PageId, (Page, BucketReps, crate::syntax::Name, BTreeSet<ObjId>)> = BTreeMap::new();
        let mut shared_forms: BTreeMap<ObjId, (Page, BucketReps, crate::syntax::Name, BTreeSet<ObjId>)> = BTreeMap::new();
        let mut copied_forms: BTreeMap<(PageId, ObjId), (Page, EditTarget, BucketReps, crate::syntax::Name, BTreeSet<ObjId>)> =
            BTreeMap::new();
        let mut form_total: BTreeMap<(ObjId, usize), usize> = BTreeMap::new();
        let mut form_matched: BTreeMap<(ObjId, usize), usize> = BTreeMap::new();
        let mut scope_names: BTreeMap<(Option<ObjId>, PageId), crate::syntax::Name> = BTreeMap::new();
        let mut planned = Vec::new();
        let mut dirty = BTreeSet::new();

        for current in PageTree::new(&self.store).pages()? {
            let images = PlacedImage::on_page(&self.store, &current)?;
            let selected = by_page.get(&current.id);
            for (index, placed) in images.iter().enumerate() {
                if let Some(form_id) = placed.scope {
                    *form_total.entry((form_id, placed.ordinal)).or_default() += 1;
                }
                if !selected.is_some_and(|set| set.contains(&index)) {
                    continue;
                }
                let name_key = match placed.scope {
                    Some(form_id) => (Some(form_id), PageId(ObjId::new(0, 0))),
                    None => (None, current.id),
                };
                let name = if let Some(existing) = scope_names.get(&name_key) {
                    existing.clone()
                } else {
                    let chosen = crate::page_images::free_name(&self.store, &placed.resources)?;
                    scope_names.insert(name_key, chosen.clone());
                    chosen
                };
                let drawing = ImageEdit::replacement_drawing(
                    &current,
                    placed,
                    shared_aspect,
                    shared_orientation,
                    &name,
                )?;
                if let Some(form_id) = placed.scope {
                    *form_matched.entry((form_id, placed.ordinal)).or_default() += 1;
                }
                dirty.insert(current.id);
                let old_id = match placed.source {
                    crate::content::ImageSource::XObject { id, .. } => Some(id),
                    crate::content::ImageSource::Inline { .. } => None,
                };
                planned.push((current.clone(), placed.scope, placed.ordinal, drawing, name, old_id));
            }
        }

        let mut partial_forms: BTreeSet<ObjId> = BTreeSet::new();
        for ((form_id, ordinal), matched_count) in &form_matched {
            let total_count = form_total.get(&(*form_id, *ordinal)).copied().unwrap_or(0);
            if *matched_count < total_count {
                partial_forms.insert(*form_id);
            }
        }

        for (current, scope, ordinal, drawing, name, old_source) in planned {
            match scope {
                None => {
                    let entry = page_buckets
                        .entry(current.id)
                        .or_insert_with(|| (current, BTreeMap::new(), name, BTreeSet::new()));
                    entry.1.insert(ordinal, drawing);
                    if let Some(src) = old_source {
                        entry.3.insert(src);
                    }
                }
                Some(form_id) if !partial_forms.contains(&form_id) => {
                    let entry = shared_forms
                        .entry(form_id)
                        .or_insert_with(|| (current, BTreeMap::new(), name, BTreeSet::new()));
                    entry.1.insert(ordinal, drawing);
                    if let Some(src) = old_source {
                        entry.3.insert(src);
                    }
                }
                Some(form_id) => {
                    let target = EditTarget::for_scope(&self.store, &current, Some(form_id))?;
                    let entry = copied_forms
                        .entry((current.id, form_id))
                        .or_insert_with(|| (current, target, BTreeMap::new(), name, BTreeSet::new()));
                    entry.2.insert(ordinal, drawing);
                    if let Some(src) = old_source {
                        entry.4.insert(src);
                    }
                }
            }
        }

        self.store.transact("Replace selected images", "", |transaction| {
            let shared_obj_id = shared_streams.allocate_shared(transaction);
            let mut apply_bucket = |page: Page, target: EditTarget, reps: BucketReps, name: crate::syntax::Name, old_sources: BTreeSet<ObjId>| -> Result<()> {
                let page_id = page.id.0;
                let mut page_dict = transaction
                    .object(page_id)?
                    .as_dict()
                    .cloned()
                    .ok_or_else(|| crate::error::Error::new("page is not a dictionary"))?;
                let mut resources = page.resources.clone();
                let scope = match target {
                    EditTarget::PageContent => None,
                    EditTarget::Form { id, .. } => Some(id),
                };
                bind_xobject(transaction, &mut resources, scope, &name, shared_obj_id)?;
                let patch = ContentPatch {
                    page: page.clone(),
                    target,
                    replacements: reps.into_iter().collect(),
                    appended: None,
                };
                patch.apply(transaction, &mut page_dict, &mut resources, &[])?;
                // Drop replaced XObject resource entries that are no longer drawn in this scope
                // so full rewrite actually reclaims the old large image stream.
                if scope.is_none() {
                    prune_unused_xobjects(transaction, &page, &page_dict, &mut resources, &old_sources, shared_obj_id)?;
                }
                if resources != page.resources {
                    page_dict.insert("Resources", Object::Dict(resources));
                }
                transaction.put(page_id, Object::Dict(page_dict))
            };
            for (_, (page, target, reps, name, old_sources)) in copied_forms {
                apply_bucket(page, target, reps, name, old_sources)?;
            }
            for (form_id, (page, reps, name, old_sources)) in shared_forms {
                apply_bucket(page, EditTarget::Form { id: form_id, copy_as: None }, reps, name, old_sources)?;
            }
            for (_, (page, reps, name, old_sources)) in page_buckets {
                apply_bucket(page, EditTarget::PageContent, reps, name, old_sources)?;
            }
            Ok(())
        })?;
        Ok(dirty.into_iter().collect())
    }

    pub fn delete_matching_images(&mut self, page: PageId, index: usize) -> Result<Vec<PageId>> {
        self.require(EditRight::ModifyContent)?;
        let target_page = self.page(page)?;
        let target = PlacedImage::nth(&self.store, &target_page, index)?;

        let mut dirty = BTreeSet::new();
        let mut page_edits: BTreeMap<PageId, (Page, BTreeSet<usize>)> = BTreeMap::new();
        let mut form_total: BTreeMap<(ObjId, usize), usize> = BTreeMap::new();
        let mut form_matched: BTreeMap<(ObjId, usize), usize> = BTreeMap::new();
        let mut form_pages: BTreeMap<(ObjId, usize), Vec<(Page, usize)>> = BTreeMap::new();

        for current in PageTree::new(&self.store).pages()? {
            let images = PlacedImage::on_page(&self.store, &current)?;
            for placed in &images {
                if let Some(form_id) = placed.scope {
                    *form_total.entry((form_id, placed.ordinal)).or_default() += 1;
                }
                if !target.same_source(&self.store, placed) {
                    continue;
                }
                dirty.insert(current.id);
                match placed.scope {
                    None => {
                        page_edits
                            .entry(current.id)
                            .or_insert_with(|| (current.clone(), BTreeSet::new()))
                            .1
                            .insert(placed.ordinal);
                    }
                    Some(form_id) => {
                        *form_matched.entry((form_id, placed.ordinal)).or_default() += 1;
                        form_pages.entry((form_id, placed.ordinal)).or_default().push((current.clone(), placed.ordinal));
                    }
                }
            }
        }

        let mut partial_forms: BTreeSet<ObjId> = BTreeSet::new();
        for ((form_id, ordinal), matched_count) in &form_matched {
            let total_count = form_total.get(&(*form_id, *ordinal)).copied().unwrap_or(0);
            if *matched_count < total_count {
                partial_forms.insert(*form_id);
            }
        }

        let mut shared_form_edits: BTreeMap<ObjId, (Page, BTreeSet<usize>)> = BTreeMap::new();
        let mut copied_form_edits: BTreeMap<(PageId, ObjId), (Page, EditTarget, BTreeSet<usize>)> = BTreeMap::new();

        for ((form_id, ordinal), _) in form_matched {
            let entries = form_pages.remove(&(form_id, ordinal)).unwrap_or_default();
            if !partial_forms.contains(&form_id) {
                if let Some((sample_page, _)) = entries.first() {
                    shared_form_edits
                        .entry(form_id)
                        .or_insert_with(|| (sample_page.clone(), BTreeSet::new()))
                        .1
                        .insert(ordinal);
                }
            } else {
                for (current, ord) in entries {
                    let edit_target = EditTarget::for_scope(&self.store, &current, Some(form_id))?;
                    copied_form_edits
                        .entry((current.id, form_id))
                        .or_insert_with(|| (current, edit_target, BTreeSet::new()))
                        .2
                        .insert(ord);
                }
            }
        }

        let mut edits = Vec::new();
        for (_, (current, ordinals)) in page_edits {
            edits.push(ImageEdit::deleting_many(current, EditTarget::PageContent, ordinals.into_iter().collect()));
        }
        for (form_id, (sample_page, ordinals)) in shared_form_edits {
            let target = EditTarget::Form { id: form_id, copy_as: None };
            edits.push(ImageEdit::deleting_many(sample_page, target, ordinals.into_iter().collect()));
        }
        for (_, (current, edit_target, ordinals)) in copied_form_edits {
            edits.push(ImageEdit::deleting_many(current, edit_target, ordinals.into_iter().collect()));
        }

        self.store.transact("Delete matching images", "", |transaction| {
            for edit in &edits {
                edit.apply(transaction)?;
            }
            Ok(())
        })?;

        Ok(dirty.into_iter().collect())
    }

    pub fn insert_image(&mut self, page: PageId, data: &[u8], center: (f64, f64)) -> Result<usize> {
        self.require(EditRight::ModifyContent)?;
        let page = self.page(page)?;
        let file = ImageFile::read(data)?;
        let shown = page.display_size();
        let (width, height) = file.natural_size;
        let scale = (shown.0 * FIT_SHARE / width).min(shown.1 * FIT_SHARE / height).min(1.0);
        let (width, height) = (width * scale, height * scale);
        let frame = ImageFrame { x: center.0 - width / 2.0, y: center.1 - height / 2.0, width, height, angle: 0.0 };
        let edit = ImageEdit::inserted(&self.store, &page, file, &frame)?;
        self.store.transact("Add image", "", |transaction| edit.apply(transaction))?;
        Ok(PlacedImage::on_page(&self.store, &self.page(page.id)?)?.len().saturating_sub(1))
    }

    pub fn move_image(&mut self, page: PageId, index: usize, frame: &ImageFrame) -> Result<()> {
        self.require(EditRight::ModifyContent)?;
        let edit = ImageEdit::moved(&self.store, &self.page(page)?, index, frame)?;
        self.store.transact("Move image", "", |transaction| edit.apply(transaction))
    }

    pub fn replace_image(&mut self, page: PageId, index: usize, data: &[u8]) -> Result<()> {
        self.require(EditRight::ModifyContent)?;
        let edit = ImageEdit::replaced(&self.store, &self.page(page)?, index, ImageFile::read(data)?)?;
        self.store.transact("Replace image", "", |transaction| edit.apply(transaction))
    }

    pub fn delete_image(&mut self, page: PageId, index: usize) -> Result<()> {
        self.require(EditRight::ModifyContent)?;
        let edit = ImageEdit::deleted(&self.store, &self.page(page)?, index)?;
        self.store.transact("Delete image", "", |transaction| edit.apply(transaction))
    }
}

fn prune_unused_xobjects(
    transaction: &crate::store::Transaction,
    page: &Page,
    page_dict: &crate::syntax::Dict,
    resources: &mut crate::syntax::Dict,
    old_sources: &BTreeSet<ObjId>,
    keep_source: ObjId,
) -> Result<()> {
    if old_sources.is_empty() {
        return Ok(());
    }
    let Some(contents) = page_dict.get("Contents") else {
        return Ok(());
    };
    let stream_refs: Vec<ObjId> = match contents {
        Object::Ref(id) => match transaction.object(*id)?.as_array() {
            Some(items) => items.iter().filter_map(Object::as_reference).collect(),
            None => vec![*id],
        },
        Object::Array(items) => items.iter().filter_map(Object::as_reference).collect(),
        _ => Vec::new(),
    };
    let mut updated_page = page.clone();
    updated_page.contents = stream_refs;
    let parsed = crate::content::ContentStream::load(transaction.store(), &updated_page)?;
    let used: BTreeSet<crate::syntax::Name> = parsed
        .operations
        .into_iter()
        .filter(|op| op.is("Do"))
        .filter_map(|op| op.operands.first().and_then(Object::as_name).cloned())
        .collect();
    let Some(xobjects_obj) = resources.get("XObject") else {
        return Ok(());
    };
    let mut xobjects = transaction.resolve(xobjects_obj)?.as_dict().cloned().unwrap_or_default();
    let to_remove: Vec<String> = xobjects
        .iter()
        .filter_map(|(name, value)| {
            let target = value.as_reference()?;
            if target == keep_source || !old_sources.contains(&target) || used.contains(name) {
                return None;
            }
            Some(String::from_utf8_lossy(name.as_bytes()).into_owned())
        })
        .collect();
    let mut changed = false;
    for key in to_remove {
        if xobjects.remove(&key).is_some() {
            changed = true;
        }
    }
    if changed {
        resources.insert("XObject", Object::Dict(xobjects));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::organize::blank_document;

    fn solid_png(width: u32, height: u32, rgb: [u8; 3]) -> Vec<u8> {
        use std::io::Write;
        fn chunk(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
            let mut out = Vec::with_capacity(12 + data.len());
            out.extend_from_slice(&(data.len() as u32).to_be_bytes());
            out.extend_from_slice(kind);
            out.extend_from_slice(data);
            let mut crc: u32 = 0xffff_ffff;
            for &byte in kind.iter().chain(data.iter()) {
                crc ^= u32::from(byte);
                for _ in 0..8 {
                    crc = if crc & 1 != 0 { (crc >> 1) ^ 0xedb8_8320 } else { crc >> 1 };
                }
            }
            out.extend_from_slice(&(!crc).to_be_bytes());
            out
        }
        let mut ihdr = Vec::with_capacity(13);
        ihdr.extend_from_slice(&width.to_be_bytes());
        ihdr.extend_from_slice(&height.to_be_bytes());
        ihdr.extend_from_slice(&[8, 2, 0, 0, 0]);
        let mut raw = Vec::with_capacity((width as usize * 3 + 1) * height as usize);
        for _ in 0..height {
            raw.push(0);
            for _ in 0..width {
                raw.extend_from_slice(&rgb);
            }
        }
        let mut enc = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
        enc.write_all(&raw).unwrap();
        let idat = enc.finish().unwrap();
        let mut png = Vec::from(*b"\x89PNG\r\n\x1a\n");
        png.extend_from_slice(&chunk(b"IHDR", &ihdr));
        png.extend_from_slice(&chunk(b"IDAT", &idat));
        png.extend_from_slice(&chunk(b"IEND", &[]));
        png
    }

    fn count_image_xobjects(doc: &Document) -> usize {
        doc.store()
            .ids()
            .into_iter()
            .filter(|id| {
                doc.store()
                    .object(*id)
                    .ok()
                    .and_then(|obj| obj.as_stream().cloned())
                    .is_some_and(|s| s.dict.name("Subtype").is_some_and(|n| n.is("Image")))
            })
            .count()
    }

    #[test]
    fn replace_images_many_shares_one_image_xobject_across_all_occurrences() {
        let mut doc = Document::open(blank_document(), "").unwrap();
        let p1 = doc.insert_blank_page(None, (612.0, 792.0)).unwrap();
        let p2 = doc.insert_blank_page(None, (612.0, 792.0)).unwrap();
        let orig = solid_png(8, 8, [10, 20, 30]);
        let replacement = solid_png(16, 12, [200, 40, 80]);
        let second_replacement = solid_png(10, 10, [40, 180, 90]);

        // Place 2 occurrences on p1 and 2 on p2 -> deduplicated to 1 original XObject.
        doc.insert_image(p1, &orig, (100.0, 100.0)).unwrap();
        doc.insert_image(p1, &orig, (300.0, 100.0)).unwrap();
        doc.insert_image(p2, &orig, (100.0, 100.0)).unwrap();
        doc.insert_image(p2, &orig, (300.0, 100.0)).unwrap();
        assert_eq!(count_image_xobjects(&doc), 1);

        // Replace all 4 occurrences with replacement -> STILL only 1 new XObject (2 total incl. unreferenced orig until full rewrite).
        let targets = vec![
            ImageMatch { page: p1, index: 0 },
            ImageMatch { page: p1, index: 1 },
            ImageMatch { page: p2, index: 0 },
            ImageMatch { page: p2, index: 1 },
        ];
        doc.replace_images_many(&targets, &replacement).unwrap();
        let saved = Document::open(doc.save(true).unwrap(), "").unwrap();
        assert_eq!(count_image_xobjects(&saved), 1);

        // Replacing one occurrence with a different image preserves both without resource-name collision.
        let mut doc2 = saved;
        doc2.replace_images_many(&[ImageMatch { page: p1, index: 0 }], &second_replacement).unwrap();
        let saved2 = Document::open(doc2.save(true).unwrap(), "").unwrap();
        assert_eq!(count_image_xobjects(&saved2), 2);
    }
}
