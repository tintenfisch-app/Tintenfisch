use crate::crypt::EditRight;
use crate::document::Document;
use crate::edit::{
    TextMatch, TextMatchMode, TextMatchOptions, TextMatchTarget, TextMatcher, apply_text_patches,
};
use crate::error::Result;
use crate::fonts::FontLibrary;
use crate::pages::PageId;

impl Document {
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
}
