use crate::crypt::EditRight;
use crate::document::{Document, DocumentView};
use crate::edit::{
    BulkTextEdit, BulkTextPlan, TextMatch, TextMatchMode, TextMatchOptions, TextMatchTarget, TextMatcher,
    apply_text_patches, plan_bulk_text_edit,
};
use crate::error::Result;
use crate::fonts::FontLibrary;
use crate::pages::PageId;

impl Document {
    pub fn paragraph_info(&self, page: PageId, line: usize, library: &FontLibrary) -> Result<TextMatch> {
        TextMatcher::new(&self.store, &self.caches.fonts, library).paragraph_info(page, line)
    }

    pub fn page_paragraphs(&self, page: PageId, library: &FontLibrary) -> Result<Vec<TextMatch>> {
        TextMatcher::new(&self.store, &self.caches.fonts, library).page_paragraphs(page)
    }

    pub fn matching_text(
        &self,
        page: PageId,
        line: usize,
        mode: TextMatchMode,
        options: TextMatchOptions,
        library: &FontLibrary,
    ) -> Result<Vec<TextMatch>> {
        TextMatcher::new(&self.store, &self.caches.fonts, library).find(page, line, mode, options)
    }

    pub fn delete_text_matches(
        &mut self,
        targets: &[TextMatchTarget],
        library: &FontLibrary,
    ) -> Result<Vec<PageId>> {
        if targets.is_empty() {
            return Ok(Vec::new());
        }
        self.require(EditRight::ModifyContent)?;
        let (patches, dirty) =
            TextMatcher::new(&self.store, &self.caches.fonts, library).plan_deletions(targets)?;
        if patches.is_empty() {
            return Ok(Vec::new());
        }
        self.store.transact("Delete matching text", "", |transaction| apply_text_patches(&patches, transaction))?;
        Ok(dirty)
    }

    pub fn plan_bulk_text(&self, edit: &BulkTextEdit, library: &FontLibrary) -> Result<BulkTextPlan> {
        plan_bulk_text_edit(&self.store, &self.caches.fonts, library, edit)
    }

    pub fn preview_bulk_text<T>(
        &mut self,
        plan: &BulkTextPlan,
        library: &FontLibrary,
        inspect: impl FnOnce(DocumentView) -> T,
    ) -> Result<T> {
        let caches = &self.caches;
        self.store
            .trial(|transaction| plan.apply(transaction), |store| inspect(DocumentView { store, caches, library }))
    }

    pub fn edit_text_matches(&mut self, edit: &BulkTextEdit, library: &FontLibrary) -> Result<Vec<PageId>> {
        if edit.targets.is_empty() {
            return Ok(Vec::new());
        }
        self.require(EditRight::ModifyContent)?;
        let plan = plan_bulk_text_edit(&self.store, &self.caches.fonts, library, edit)?;
        if plan.is_empty() {
            return Ok(Vec::new());
        }
        let dirty = plan.dirty_pages().to_vec();
        self.store.transact("Edit matching text", "", |transaction| plan.apply(transaction))?;
        Ok(dirty)
    }
}
