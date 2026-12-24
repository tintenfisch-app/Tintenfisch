use std::collections::{BTreeMap, BTreeSet};

use crate::crypt::EditRight;
use crate::document::Document;
use crate::edit::EditTarget;
use crate::error::Result;
use crate::page_images::{ImageEdit, ImageFile, ImageFrame, PlacedImage};
use crate::pages::{Page, PageId, PageTree};
use crate::syntax::ObjId;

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
        let target_page = self.page(page)?;
        let target = PlacedImage::nth(&self.store, &target_page, index)?;
        let mut matches = Vec::new();
        for current in PageTree::new(&self.store).pages()? {
            let images = PlacedImage::on_page(&self.store, &current)?;
            for (found_index, placed) in images.iter().enumerate() {
                if target.same_source(&self.store, placed) {
                    matches.push(ImageMatch { page: current.id, index: found_index });
                }
            }
        }
        Ok(matches)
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
