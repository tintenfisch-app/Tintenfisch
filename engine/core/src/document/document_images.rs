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

        // Validate image data upfront before planning.
        let _ = ImageFile::read(data)?;

        let mut page_buckets: BTreeMap<PageId, (Page, BTreeMap<usize, Vec<u8>>, Vec<_>)> = BTreeMap::new();
        let mut shared_forms: BTreeMap<ObjId, (Page, BTreeMap<usize, Vec<u8>>, Vec<_>)> = BTreeMap::new();
        let mut copied_forms: BTreeMap<(PageId, ObjId), (Page, EditTarget, BTreeMap<usize, Vec<u8>>, Vec<_>)> =
            BTreeMap::new();
        let mut form_total: BTreeMap<(ObjId, usize), usize> = BTreeMap::new();
        let mut form_matched: BTreeMap<(ObjId, usize), usize> = BTreeMap::new();
        let mut planned = Vec::new();
        let mut dirty = BTreeSet::new();

        let mut counter = 0usize;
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
                let file = ImageFile::read(data)?;
                let name = crate::syntax::Name::new(format!("TfImgRep{counter}"));
                counter += 1;
                let edit = ImageEdit::replaced_with_name(&self.store, &current, index, file, name)?;
                let (patch, added) = edit.into_parts();
                if let Some(form_id) = placed.scope {
                    *form_matched.entry((form_id, placed.ordinal)).or_default() += 1;
                }
                dirty.insert(current.id);
                planned.push((current.clone(), placed.scope, patch.replacements, added));
            }
        }

        let mut partial_forms: BTreeSet<ObjId> = BTreeSet::new();
        for ((form_id, ordinal), matched_count) in &form_matched {
            let total_count = form_total.get(&(*form_id, *ordinal)).copied().unwrap_or(0);
            if *matched_count < total_count {
                partial_forms.insert(*form_id);
            }
        }

        for (current, scope, replacements, added) in planned {
            match scope {
                None => {
                    let entry = page_buckets
                        .entry(current.id)
                        .or_insert_with(|| (current, BTreeMap::new(), Vec::new()));
                    for (ord, bytes) in replacements {
                        entry.1.insert(ord, bytes);
                    }
                    if let Some(img) = added {
                        entry.2.push(img);
                    }
                }
                Some(form_id) if !partial_forms.contains(&form_id) => {
                    let entry = shared_forms
                        .entry(form_id)
                        .or_insert_with(|| (current, BTreeMap::new(), Vec::new()));
                    for (ord, bytes) in replacements {
                        entry.1.insert(ord, bytes);
                    }
                    if let Some(img) = added {
                        entry.2.push(img);
                    }
                }
                Some(form_id) => {
                    let target = EditTarget::for_scope(&self.store, &current, Some(form_id))?;
                    let entry = copied_forms
                        .entry((current.id, form_id))
                        .or_insert_with(|| (current, target, BTreeMap::new(), Vec::new()));
                    for (ord, bytes) in replacements {
                        entry.2.insert(ord, bytes);
                    }
                    if let Some(img) = added {
                        entry.3.push(img);
                    }
                }
            }
        }

        self.store.transact("Replace selected images", "", |transaction| {
            let mut apply_bucket = |page: Page, target: EditTarget, reps: BTreeMap<usize, Vec<u8>>, added: Vec<crate::page_images::AddedImage>| -> Result<()> {
                let page_id = page.id.0;
                let mut page_dict = transaction
                    .object(page_id)?
                    .as_dict()
                    .cloned()
                    .ok_or_else(|| crate::error::Error::new("page is not a dictionary"))?;
                let mut resources = page.resources.clone();
                for img in &added {
                    let obj_id = img.streams.allocate(transaction);
                    bind_xobject(transaction, &mut resources, img.scope, &img.name, obj_id)?;
                }
                let patch = ContentPatch {
                    page: page.clone(),
                    target,
                    replacements: reps.into_iter().collect(),
                    appended: None,
                };
                patch.apply(transaction, &mut page_dict, &mut resources, &[])?;
                if resources != page.resources {
                    page_dict.insert("Resources", Object::Dict(resources));
                }
                transaction.put(page_id, Object::Dict(page_dict))
            };
            for (_, (page, target, reps, added)) in copied_forms {
                apply_bucket(page, target, reps, added)?;
            }
            for (form_id, (page, reps, added)) in shared_forms {
                apply_bucket(page, EditTarget::Form { id: form_id, copy_as: None }, reps, added)?;
            }
            for (_, (page, reps, added)) in page_buckets {
                apply_bucket(page, EditTarget::PageContent, reps, added)?;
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
