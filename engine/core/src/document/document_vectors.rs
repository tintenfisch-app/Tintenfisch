use crate::crypt::EditRight;
use crate::document::Document;
use crate::error::{Error, Result};
use crate::geometry::Matrix;
use crate::page_vectors::{
    DisplaySegment, PlacedVector, VectorEdit, VectorGroupMatch, VectorMatch, VectorMatchOptions, VectorOrder,
    VectorStylePatch, export_svg, find_matching_vectors, parse_svg,
};
use crate::pages::{Page, PageId, PageTree};

impl Document {
    pub fn vectors(&self, page: PageId) -> Result<Vec<PlacedVector>> {
        let page = self.page(page)?;
        PlacedVector::on_page(&self.store, &page)
    }

    pub fn matching_vectors(&self, page: PageId, index: usize) -> Result<Vec<VectorMatch>> {
        let target_page = self.page(page)?;
        let target = PlacedVector::nth(&self.store, &target_page, index)?;
        let mut matches = Vec::new();
        for current in PageTree::new(&self.store).pages()? {
            let vectors = PlacedVector::on_page(&self.store, &current)?;
            for (found_index, candidate) in vectors.iter().enumerate() {
                if target.matches_other(candidate) {
                    matches.push(VectorMatch { page: current.id, index: found_index });
                }
            }
        }
        Ok(matches)
    }

    pub fn matching_vector_groups(
        &self,
        page: PageId,
        indices: &[usize],
        options: &VectorMatchOptions,
    ) -> Result<Vec<VectorGroupMatch>> {
        let source_page = self.page(page)?;
        find_matching_vectors(&self.store, &source_page, indices, options)
    }

    pub fn transform_vectors(&mut self, page: PageId, indices: &[usize], delta_display: Matrix) -> Result<()> {
        self.transform_vectors_many(&[(page, indices.to_vec())], delta_display)?;
        Ok(())
    }

    pub fn transform_vectors_many(
        &mut self,
        targets: &[(PageId, Vec<usize>)],
        delta_display: Matrix,
    ) -> Result<Vec<PageId>> {
        if targets.is_empty() {
            return Ok(Vec::new());
        }
        self.require(EditRight::ModifyContent)?;
        let resolved: Vec<(Page, Vec<usize>)> = targets
            .iter()
            .map(|(page_id, indices)| Ok((self.page(*page_id)?, indices.clone())))
            .collect::<Result<Vec<_>>>()?;
        let (edits, dirty) = VectorEdit::plan_transform_across_pages(&self.store, &resolved, delta_display)?;
        if edits.is_empty() {
            return Ok(Vec::new());
        }
        self.store.transact("Transform shapes", "", |transaction| {
            for edit in &edits {
                edit.apply(transaction)?;
            }
            Ok(())
        })?;
        Ok(dirty)
    }

    pub fn restyle_vectors(&mut self, page: PageId, indices: &[usize], style: &VectorStylePatch) -> Result<()> {
        self.restyle_vectors_many(&[(page, indices.to_vec())], style)?;
        Ok(())
    }

    pub fn restyle_vectors_many(
        &mut self,
        targets: &[(PageId, Vec<usize>)],
        style: &VectorStylePatch,
    ) -> Result<Vec<PageId>> {
        if targets.is_empty() {
            return Ok(Vec::new());
        }
        self.require(EditRight::ModifyContent)?;
        let resolved: Vec<(Page, Vec<usize>)> = targets
            .iter()
            .map(|(page_id, indices)| Ok((self.page(*page_id)?, indices.clone())))
            .collect::<Result<Vec<_>>>()?;
        let (edits, dirty) = VectorEdit::plan_restyle_across_pages(&self.store, &resolved, style)?;
        if edits.is_empty() {
            return Ok(Vec::new());
        }
        self.store.transact("Restyle shapes", "", |transaction| {
            for edit in &edits {
                edit.apply(transaction)?;
            }
            Ok(())
        })?;
        Ok(dirty)
    }

    pub fn reshape_vector(&mut self, page: PageId, index: usize, segments: &[DisplaySegment]) -> Result<()> {
        self.require(EditRight::ModifyContent)?;
        let page = self.page(page)?;
        let edit = VectorEdit::reshaped(&self.store, &page, index, segments)?;
        self.store.transact("Reshape shape", "", |transaction| edit.apply(transaction))
    }

    pub fn reorder_vectors(&mut self, page: PageId, indices: &[usize], order: VectorOrder) -> Result<()> {
        self.require(EditRight::ModifyContent)?;
        let page = self.page(page)?;
        let edit = VectorEdit::reordered(&self.store, &page, indices, order)?;
        self.store.transact("Reorder shapes", "", |transaction| edit.apply(transaction))
    }

    pub fn delete_vectors(&mut self, targets: &[(PageId, Vec<usize>)]) -> Result<Vec<PageId>> {
        if targets.is_empty() {
            return Ok(Vec::new());
        }
        self.require(EditRight::ModifyContent)?;
        let resolved: Vec<(Page, Vec<usize>)> = targets
            .iter()
            .map(|(page_id, indices)| Ok((self.page(*page_id)?, indices.clone())))
            .collect::<Result<Vec<_>>>()?;
        let (edits, dirty) = VectorEdit::plan_delete_across_pages(&self.store, &resolved)?;
        if edits.is_empty() {
            return Ok(Vec::new());
        }
        self.store.transact("Delete shapes", "", |transaction| {
            for edit in &edits {
                edit.apply(transaction)?;
            }
            Ok(())
        })?;
        Ok(dirty)
    }

    pub fn export_vectors_svg(&self, page: PageId, indices: &[usize]) -> Result<String> {
        let page = self.page(page)?;
        let all = PlacedVector::on_page(&self.store, &page)?;
        let selected: Vec<&PlacedVector> = indices.iter().filter_map(|&idx| all.get(idx)).collect();
        if selected.is_empty() {
            return Err(Error::new("no vectors selected"));
        }
        Ok(export_svg(&selected))
    }

    pub fn insert_svg(&mut self, page: PageId, svg_text: &str, center: (f64, f64)) -> Result<()> {
        self.require(EditRight::ModifyContent)?;
        let page = self.page(page)?;
        let parsed = parse_svg(svg_text)?;
        let edit = VectorEdit::inserted_svg(&page, &parsed, center)?;
        self.store.transact("Insert SVG", "", |transaction| edit.apply(transaction))
    }

    pub fn replace_vectors_with_svg(&mut self, page: PageId, indices: &[usize], svg_text: &str) -> Result<()> {
        self.require(EditRight::ModifyContent)?;
        let page_obj = self.page(page)?;
        let all = PlacedVector::on_page(&self.store, &page_obj)?;
        let selected: Vec<&PlacedVector> = indices.iter().filter_map(|&idx| all.get(idx)).collect();
        if selected.is_empty() {
            return Err(Error::new("no vectors selected"));
        }
        let min_x = selected.iter().map(|v| v.frame.x).fold(f64::INFINITY, f64::min);
        let min_y = selected.iter().map(|v| v.frame.y).fold(f64::INFINITY, f64::min);
        let max_x = selected.iter().map(|v| v.frame.x + v.frame.width).fold(f64::NEG_INFINITY, f64::max);
        let max_y = selected.iter().map(|v| v.frame.y + v.frame.height).fold(f64::NEG_INFINITY, f64::max);
        let center = ((min_x + max_x) / 2.0, (min_y + max_y) / 2.0);
        let parsed = parse_svg(svg_text)?;
        let (delete_edits, _) = VectorEdit::plan_delete_across_pages(&self.store, &[(page_obj.clone(), indices.to_vec())])?;
        let insert_edit = VectorEdit::inserted_svg(&page_obj, &parsed, center)?;
        self.store.transact("Replace with SVG", "", |transaction| {
            for edit in &delete_edits {
                edit.apply(transaction)?;
            }
            insert_edit.apply(transaction)
        })
    }
}
