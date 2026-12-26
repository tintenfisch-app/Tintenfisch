use std::collections::{BTreeMap, BTreeSet};

use crate::crypt::EditRight;
use crate::document::{Document, ImageMatch};
use crate::edit::{
    BulkTextEdit, BulkTextTarget, ContentPatch, EditTarget, FallbackGlyphs, PageText, TextMatchMode, TextMatchTarget,
    TextMatcher, display_bounds_of_lines, normalize_text, paragraph_ranges, paragraph_text, pattern_of,
    plan_bulk_text_edit,
};
use crate::error::{Error, Result};
use crate::fonts::FontLibrary;
use crate::geometry::Matrix;
use crate::page_images::{ImageEdit, ImageFrame, PlacedImage};
use crate::page_vectors::{
    PlacedVector, VectorEdit, VectorMatchScope, VectorMatchStrictness, same_edge_position, shapes_match, union_frame,
};
use crate::pages::{Page, PageId, PageTree};
use crate::store::Transaction;
use crate::syntax::{Name, ObjId, Object};

const TEMPLATE_OFFSET_TOLERANCE_PT: f64 = 4.0;

#[derive(Clone, Debug, Default)]
pub struct MixedObjectSelection {
    pub images: Vec<ImageMatch>,
    pub text: Vec<TextMatchTarget>,
    pub vectors: Vec<(PageId, Vec<usize>)>,
}

impl MixedObjectSelection {
    pub fn is_empty(&self) -> bool {
        self.images.is_empty() && self.text.is_empty() && self.vectors.is_empty()
    }
}

#[derive(Clone, Debug)]
pub struct ObjectMatchOptions {
    pub scope: VectorMatchScope,
    pub position_tolerance: f64,
    pub vector_strictness: VectorMatchStrictness,
    pub text_mode: TextMatchMode,
    pub page_ids: Option<Vec<PageId>>,
}

impl Default for ObjectMatchOptions {
    fn default() -> Self {
        Self {
            scope: VectorMatchScope::SamePosition,
            position_tolerance: 4.0,
            vector_strictness: VectorMatchStrictness::Exact,
            text_mode: TextMatchMode::Exact,
            page_ids: None,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct ObjectGroupMatch {
    pub page: PageId,
    pub images: Vec<usize>,
    pub text_lines: Vec<Vec<usize>>,
    pub vectors: Vec<usize>,
    pub frame: ImageFrame,
}

#[derive(Default)]
struct StreamBucket {
    page: Option<Page>,
    target: Option<EditTarget>,
    replacements: BTreeMap<usize, Vec<u8>>,
    fallbacks: Vec<(Name, FallbackGlyphs)>,
    form_matrix: Option<Matrix>,
}

impl StreamBucket {
    fn merge_patch(
        &mut self,
        page: Page,
        target: EditTarget,
        replacements: Vec<(usize, Vec<u8>)>,
        fallbacks: Vec<(Name, FallbackGlyphs)>,
        form_matrix: Option<Matrix>,
    ) -> Result<()> {
        if self.page.is_none() {
            self.page = Some(page);
            self.target = Some(target);
        }
        if form_matrix.is_some() {
            self.form_matrix = form_matrix;
        }
        let renames = merge_fallbacks(&mut self.fallbacks, fallbacks);
        for (ordinal, mut bytes) in replacements {
            if !renames.is_empty() {
                apply_font_renames(&mut bytes, &renames);
            }
            if let Some(existing) = self.replacements.get(&ordinal)
                && existing != &bytes
            {
                return Err(Error::unsupported(
                    "two selected objects share the same PDF operation and cannot be edited together",
                ));
            }
            self.replacements.insert(ordinal, bytes);
        }
        Ok(())
    }
}

fn merge_fallbacks(dest: &mut Vec<(Name, FallbackGlyphs)>, incoming: Vec<(Name, FallbackGlyphs)>) -> Vec<(Name, Name)> {
    let mut renames = Vec::new();
    for (name, glyphs) in incoming {
        if let Some((existing_name, existing_glyphs)) = dest.iter_mut().find(|(_, existing)| existing.can_merge(&glyphs)) {
            existing_glyphs.merge_from(&glyphs);
            if *existing_name != name {
                renames.push((name, existing_name.clone()));
            }
            continue;
        }
        if dest.iter().any(|(existing, _)| existing == &name) {
            let mut suffix = 0usize;
            let unique = loop {
                let candidate = Name::new(format!("TfObj{suffix}"));
                if !dest.iter().any(|(existing, _)| existing == &candidate) {
                    break candidate;
                }
                suffix += 1;
            };
            renames.push((name, unique.clone()));
            dest.push((unique, glyphs));
        } else {
            dest.push((name, glyphs));
        }
    }
    renames
}

fn apply_font_renames(bytes: &mut Vec<u8>, renames: &[(Name, Name)]) {
    for (from, to) in renames {
        let mut needle = Vec::with_capacity(from.as_bytes().len() + 2);
        needle.push(b'/');
        needle.extend_from_slice(from.as_bytes());
        let mut replacement = Vec::with_capacity(to.as_bytes().len() + 2);
        replacement.push(b'/');
        replacement.extend_from_slice(to.as_bytes());
        let mut out = Vec::with_capacity(bytes.len());
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i..].starts_with(&needle) {
                let after = bytes.get(i + needle.len()).copied();
                let boundary = after.is_none_or(|b| {
                    matches!(b, b' ' | b'\n' | b'\r' | b'\t' | b'/' | b'[' | b']' | b'<' | b'>' | b'(' | b')')
                });
                if boundary {
                    out.extend_from_slice(&replacement);
                    i += needle.len();
                    continue;
                }
            }
            out.push(bytes[i]);
            i += 1;
        }
        *bytes = out;
    }
}

/// Merge patches across images, text, and vectors so each page content stream and each shared/copied
/// form XObject is spliced ONCE, with copy-on-write applied before any in-place shared form update.
pub(crate) fn apply_merged_patches(
    patches: Vec<(ContentPatch, Vec<(Name, FallbackGlyphs)>, Option<Matrix>)>,
    transaction: &mut Transaction,
) -> Result<()> {
    let mut page_buckets: BTreeMap<PageId, StreamBucket> = BTreeMap::new();
    let mut shared_form_buckets: BTreeMap<ObjId, StreamBucket> = BTreeMap::new();
    let mut copied_form_buckets: BTreeMap<(PageId, ObjId), StreamBucket> = BTreeMap::new();

    for (patch, fallbacks, form_matrix) in patches {
        if patch.is_empty() && form_matrix.is_none() {
            continue;
        }
        match patch.target.clone() {
            EditTarget::PageContent => {
                page_buckets
                    .entry(patch.page.id)
                    .or_default()
                    .merge_patch(patch.page, patch.target, patch.replacements, fallbacks, None)?;
            }
            EditTarget::Form { id, copy_as: None } => {
                shared_form_buckets
                    .entry(id)
                    .or_default()
                    .merge_patch(patch.page, patch.target, patch.replacements, fallbacks, form_matrix)?;
            }
            EditTarget::Form { id, copy_as: Some(_) } => {
                copied_form_buckets
                    .entry((patch.page.id, id))
                    .or_default()
                    .merge_patch(patch.page, patch.target, patch.replacements, fallbacks, form_matrix)?;
            }
        }
    }

    // If a shared form also has a private copy on some page, fold the shared edits into that copy
    // so the copy gets all edits cleanly when reading the original untouched form stream.
    for ((_, form_id), copied_bucket) in copied_form_buckets.iter_mut() {
        if let Some(shared_bucket) = shared_form_buckets.get(form_id) {
            let shared_reps: Vec<(usize, Vec<u8>)> =
                shared_bucket.replacements.iter().map(|(&ord, bytes)| (ord, bytes.clone())).collect();
            let shared_fallbacks = shared_bucket.fallbacks.clone();
            if let (Some(page), Some(target)) = (copied_bucket.page.clone(), copied_bucket.target.clone()) {
                copied_bucket.merge_patch(page, target, shared_reps, shared_fallbacks, shared_bucket.form_matrix)?;
            }
        }
    }

    // Apply copied forms FIRST (against untouched shared form bytes), then shared forms, then pages.
    let ordered = copied_form_buckets
        .into_values()
        .chain(shared_form_buckets.into_values())
        .chain(page_buckets.into_values());
    for bucket in ordered {
        let (Some(page), Some(target)) = (bucket.page, bucket.target) else { continue };
        if bucket.replacements.is_empty() && bucket.form_matrix.is_none() {
            continue;
        }
        let patch = ContentPatch {
            page: page.clone(),
            target,
            replacements: bucket.replacements.into_iter().collect(),
            appended: None,
        };
        let page_id = page.id.0;
        let mut page_dict =
            transaction.object(page_id)?.as_dict().cloned().ok_or_else(|| Error::new("page is not a dictionary"))?;
        let mut resources = page.resources.clone();
        let fonts = bucket
            .fallbacks
            .iter()
            .map(|(name, glyphs)| Ok::<_, Error>((name.clone(), glyphs.embed(transaction)?)))
            .collect::<Result<Vec<_>>>()?;
        patch.apply_with_form_matrix(transaction, &mut page_dict, &mut resources, &fonts, bucket.form_matrix)?;
        if resources != page.resources {
            page_dict.insert("Resources", Object::Dict(resources));
        }
        transaction.put(page_id, Object::Dict(page_dict))?;
    }
    Ok(())
}

impl Document {
    pub fn delete_objects(&mut self, selection: &MixedObjectSelection, library: &FontLibrary) -> Result<Vec<PageId>> {
        if selection.is_empty() {
            return Ok(Vec::new());
        }
        self.require(EditRight::ModifyContent)?;

        let mut all_patches: Vec<(ContentPatch, Vec<(Name, FallbackGlyphs)>, Option<Matrix>)> = Vec::new();
        let mut dirty: BTreeSet<PageId> = BTreeSet::new();

        if !selection.images.is_empty() {
            let (image_patches, image_dirty) = self.plan_delete_images_many(&selection.images)?;
            for patch in image_patches {
                all_patches.push((patch, Vec::new(), None));
            }
            dirty.extend(image_dirty);
        }
        if !selection.text.is_empty() {
            let (text_patches, text_dirty) =
                TextMatcher::new(&self.store, &self.caches.fonts, library).plan_deletions(&selection.text)?;
            for patch in text_patches {
                all_patches.push((patch, Vec::new(), None));
            }
            dirty.extend(text_dirty);
        }
        if !selection.vectors.is_empty() {
            let resolved: Vec<(Page, Vec<usize>)> = selection
                .vectors
                .iter()
                .map(|(page_id, indices)| Ok((self.page(*page_id)?, indices.clone())))
                .collect::<Result<Vec<_>>>()?;
            let (vector_edits, vector_dirty) = VectorEdit::plan_delete_across_pages(&self.store, &resolved)?;
            for edit in vector_edits {
                all_patches.push((edit.into_patch(), Vec::new(), None));
            }
            dirty.extend(vector_dirty);
        }

        if all_patches.is_empty() {
            return Ok(Vec::new());
        }

        self.store.transact("Delete selected objects", "", |transaction| {
            apply_merged_patches(all_patches, transaction)
        })?;
        Ok(dirty.into_iter().collect())
    }

    pub fn move_objects(
        &mut self,
        selection: &MixedObjectSelection,
        dx: f64,
        dy: f64,
        library: &FontLibrary,
    ) -> Result<Vec<PageId>> {
        if selection.is_empty() || (dx.abs() < 1e-9 && dy.abs() < 1e-9) {
            return Ok(Vec::new());
        }
        self.require(EditRight::ModifyContent)?;

        let mut all_patches: Vec<(ContentPatch, Vec<(Name, FallbackGlyphs)>, Option<Matrix>)> = Vec::new();
        let mut dirty: BTreeSet<PageId> = BTreeSet::new();

        if !selection.images.is_empty() {
            let (image_patches, image_dirty) = self.plan_move_images_many(&selection.images, dx, dy)?;
            for (patch, form_matrix) in image_patches {
                all_patches.push((patch, Vec::new(), form_matrix));
            }
            dirty.extend(image_dirty);
        }
        if !selection.text.is_empty() {
            let bulk = BulkTextEdit {
                targets: selection
                    .text
                    .iter()
                    .map(|target| BulkTextTarget {
                        page: target.page,
                        lines: target.lines.clone(),
                        replacement_text: None,
                    })
                    .collect(),
                replace: None,
                style: None,
                offset: Some((dx, dy)),
                width: None,
            };
            let plan = plan_bulk_text_edit(&self.store, &self.caches.fonts, library, &bulk)?;
            let (text_patches, text_dirty) = plan.into_parts();
            all_patches.extend(text_patches.into_iter().map(|(p, f)| (p, f, None)));
            dirty.extend(text_dirty);
        }
        if !selection.vectors.is_empty() {
            let resolved: Vec<(Page, Vec<usize>)> = selection
                .vectors
                .iter()
                .map(|(page_id, indices)| Ok((self.page(*page_id)?, indices.clone())))
                .collect::<Result<Vec<_>>>()?;
            let delta = Matrix::translate(dx, dy);
            let (vector_edits, vector_dirty) =
                VectorEdit::plan_transform_across_pages(&self.store, &resolved, delta)?;
            for edit in vector_edits {
                all_patches.push((edit.into_patch(), Vec::new(), None));
            }
            dirty.extend(vector_dirty);
        }

        if all_patches.is_empty() {
            return Ok(Vec::new());
        }

        self.store.transact("Move selected objects", "", |transaction| {
            apply_merged_patches(all_patches, transaction)
        })?;
        Ok(dirty.into_iter().collect())
    }

    pub fn matching_object_groups(
        &self,
        source_page_id: PageId,
        selection: &MixedObjectSelection,
        options: &ObjectMatchOptions,
        library: &FontLibrary,
    ) -> Result<Vec<ObjectGroupMatch>> {
        let source_page = self.page(source_page_id)?;
        let source_size = source_page.display_size();

        let source_images_all = PlacedImage::on_page(&self.store, &source_page)?;
        let template_images: Vec<&PlacedImage> = selection
            .images
            .iter()
            .filter(|m| m.page == source_page_id)
            .filter_map(|m| source_images_all.get(m.index))
            .collect();

        let source_text_page = PageText::extract(&self.store, &self.caches.fonts, library, source_page_id)?;
        let source_lines = source_text_page.layout.lines();
        let mut template_texts: Vec<(String, ImageFrame)> = Vec::new();
        for target in selection.text.iter().filter(|t| t.page == source_page_id) {
            let lines: Vec<_> = target.lines.iter().filter_map(|&idx| source_lines.get(idx).cloned()).collect();
            if lines.is_empty() {
                continue;
            }
            let norm = normalize_text(&paragraph_text(&lines));
            if norm.is_empty() {
                continue;
            }
            let key = if options.text_mode == TextMatchMode::Pattern { pattern_of(&norm) } else { norm };
            let rect = display_bounds_of_lines(&lines);
            template_texts.push((key, ImageFrame { x: rect.x0, y: rect.y0, width: rect.width(), height: rect.height(), angle: 0.0 }));
        }

        let source_vectors_all = PlacedVector::on_page(&self.store, &source_page)?;
        let template_vectors: Vec<&PlacedVector> = selection
            .vectors
            .iter()
            .filter(|(pid, _)| *pid == source_page_id)
            .flat_map(|(_, indices)| indices.iter().filter_map(|&idx| source_vectors_all.get(idx)))
            .collect();

        if template_images.is_empty() && template_texts.is_empty() && template_vectors.is_empty() {
            return Ok(Vec::new());
        }

        let allowed: Option<BTreeSet<PageId>> =
            options.page_ids.as_ref().map(|ids| ids.iter().copied().collect());

        // Pick the most selective anchor: image -> text -> vector.
        enum TemplateItem {
            Image(usize),
            Text(usize),
            Vector(usize),
        }
        let anchor = if !template_images.is_empty() {
            TemplateItem::Image(0)
        } else if !template_texts.is_empty() {
            TemplateItem::Text(0)
        } else {
            TemplateItem::Vector(0)
        };
        let anchor_frame = match anchor {
            TemplateItem::Image(i) => template_images[i].frame,
            TemplateItem::Text(i) => template_texts[i].1,
            TemplateItem::Vector(i) => template_vectors[i].frame,
        };
        let (ax, ay) = (anchor_frame.x, anchor_frame.y);

        let mut results = Vec::new();
        for current in PageTree::new(&self.store).pages()? {
            if let Some(allowed) = &allowed
                && !allowed.contains(&current.id)
            {
                continue;
            }
            let target_size = current.display_size();
            let cand_images = if template_images.is_empty() { Vec::new() } else { PlacedImage::on_page(&self.store, &current)? };
            let cand_vectors = if template_vectors.is_empty() { Vec::new() } else { PlacedVector::on_page(&self.store, &current)? };
            let cand_texts: Vec<(Vec<usize>, String, ImageFrame)> = if template_texts.is_empty() {
                Vec::new()
            } else {
                let page_text = PageText::extract(&self.store, &self.caches.fonts, library, current.id)?;
                let all_lines = page_text.layout.lines();
                paragraph_ranges(&page_text)
                    .into_iter()
                    .filter_map(|range| {
                        let slice = &all_lines[range.start..range.end];
                        let norm = normalize_text(&paragraph_text(slice));
                        if norm.is_empty() {
                            return None;
                        }
                        let key = if options.text_mode == TextMatchMode::Pattern { pattern_of(&norm) } else { norm };
                        let rect = display_bounds_of_lines(slice);
                        Some((
                            (range.start..range.end).collect(),
                            key,
                            ImageFrame { x: rect.x0, y: rect.y0, width: rect.width(), height: rect.height(), angle: 0.0 },
                        ))
                    })
                    .collect()
            };

            let mut used_img = vec![false; cand_images.len()];
            let mut used_txt = vec![false; cand_texts.len()];
            let mut used_vec = vec![false; cand_vectors.len()];

            let anchor_candidates: Vec<(usize, ImageFrame)> = match anchor {
                TemplateItem::Image(i) => cand_images
                    .iter()
                    .enumerate()
                    .filter(|(_, cand)| template_images[i].same_source(&self.store, cand))
                    .map(|(idx, cand)| (idx, cand.frame))
                    .collect(),
                TemplateItem::Text(i) => cand_texts
                    .iter()
                    .enumerate()
                    .filter(|(_, (_, key, _))| key == &template_texts[i].0)
                    .map(|(idx, (_, _, frame))| (idx, *frame))
                    .collect(),
                TemplateItem::Vector(i) => cand_vectors
                    .iter()
                    .enumerate()
                    .filter(|(_, cand)| shapes_match(template_vectors[i], cand, options.vector_strictness))
                    .map(|(idx, cand)| (idx, cand.frame))
                    .collect(),
            };

            for (a_idx, a_cand_frame) in anchor_candidates {
                if options.scope == VectorMatchScope::SamePosition
                    && !same_edge_position(
                        &anchor_frame,
                        source_size,
                        &a_cand_frame,
                        target_size,
                        options.position_tolerance,
                    )
                {
                    continue;
                }
                match anchor {
                    TemplateItem::Image(_) if used_img[a_idx] => continue,
                    TemplateItem::Text(_) if used_txt[a_idx] => continue,
                    TemplateItem::Vector(_) if used_vec[a_idx] => continue,
                    _ => {}
                }

                let mut matched_img: Vec<usize> = Vec::new();
                let mut matched_txt: Vec<usize> = Vec::new();
                let mut matched_vec: Vec<usize> = Vec::new();
                let mut frames: Vec<ImageFrame> = vec![a_cand_frame];

                match anchor {
                    TemplateItem::Image(_) => matched_img.push(a_idx),
                    TemplateItem::Text(_) => matched_txt.push(a_idx),
                    TemplateItem::Vector(_) => matched_vec.push(a_idx),
                }

                let mut complete = true;
                let offset_tol = TEMPLATE_OFFSET_TOLERANCE_PT.max(options.position_tolerance);

                for (i, t_img) in template_images.iter().enumerate() {
                    if matches!(anchor, TemplateItem::Image(ai) if ai == i) {
                        continue;
                    }
                    let exp_dx = t_img.frame.x - ax;
                    let exp_dy = t_img.frame.y - ay;
                    let found = cand_images.iter().enumerate().find(|(ci, cand)| {
                        !used_img[*ci]
                            && !matched_img.contains(ci)
                            && t_img.same_source(&self.store, cand)
                            && ((cand.frame.x - a_cand_frame.x) - exp_dx).abs() <= offset_tol
                            && ((cand.frame.y - a_cand_frame.y) - exp_dy).abs() <= offset_tol
                    });
                    if let Some((ci, cand)) = found {
                        matched_img.push(ci);
                        frames.push(cand.frame);
                    } else {
                        complete = false;
                        break;
                    }
                }

                if complete {
                    for (i, (t_key, t_frame)) in template_texts.iter().enumerate() {
                        if matches!(anchor, TemplateItem::Text(ai) if ai == i) {
                            continue;
                        }
                        let exp_dx = t_frame.x - ax;
                        let exp_dy = t_frame.y - ay;
                        let found = cand_texts.iter().enumerate().find(|(ci, (_, key, frame))| {
                            !used_txt[*ci]
                                && !matched_txt.contains(ci)
                                && key == t_key
                                && ((frame.x - a_cand_frame.x) - exp_dx).abs() <= offset_tol
                                && ((frame.y - a_cand_frame.y) - exp_dy).abs() <= offset_tol
                        });
                        if let Some((ci, (_, _, frame))) = found {
                            matched_txt.push(ci);
                            frames.push(*frame);
                        } else {
                            complete = false;
                            break;
                        }
                    }
                }

                if complete {
                    for (i, t_vec) in template_vectors.iter().enumerate() {
                        if matches!(anchor, TemplateItem::Vector(ai) if ai == i) {
                            continue;
                        }
                        let exp_dx = t_vec.frame.x - ax;
                        let exp_dy = t_vec.frame.y - ay;
                        let found = cand_vectors.iter().enumerate().find(|(ci, cand)| {
                            !used_vec[*ci]
                                && !matched_vec.contains(ci)
                                && shapes_match(t_vec, cand, options.vector_strictness)
                                && ((cand.frame.x - a_cand_frame.x) - exp_dx).abs() <= offset_tol
                                && ((cand.frame.y - a_cand_frame.y) - exp_dy).abs() <= offset_tol
                        });
                        if let Some((ci, cand)) = found {
                            matched_vec.push(ci);
                            frames.push(cand.frame);
                        } else {
                            complete = false;
                            break;
                        }
                    }
                }

                if complete {
                    for &ci in &matched_img {
                        used_img[ci] = true;
                    }
                    for &ci in &matched_txt {
                        used_txt[ci] = true;
                    }
                    for &ci in &matched_vec {
                        used_vec[ci] = true;
                    }
                    matched_img.sort_unstable();
                    matched_vec.sort_unstable();
                    let text_lines: Vec<Vec<usize>> =
                        matched_txt.into_iter().map(|ci| cand_texts[ci].0.clone()).collect();
                    results.push(ObjectGroupMatch {
                        page: current.id,
                        images: matched_img,
                        text_lines,
                        vectors: matched_vec,
                        frame: union_frame(frames.iter()),
                    });
                }
            }
        }
        Ok(results)
    }

    pub(crate) fn plan_delete_images_many(&self, targets: &[ImageMatch]) -> Result<(Vec<ContentPatch>, Vec<PageId>)> {
        let mut by_page: BTreeMap<PageId, BTreeSet<usize>> = BTreeMap::new();
        for target in targets {
            by_page.entry(target.page).or_default().insert(target.index);
        }

        let mut dirty = BTreeSet::new();
        let mut page_edits: BTreeMap<PageId, (Page, BTreeSet<usize>)> = BTreeMap::new();
        let mut form_total: BTreeMap<(ObjId, usize), usize> = BTreeMap::new();
        let mut form_matched: BTreeMap<(ObjId, usize), usize> = BTreeMap::new();
        let mut form_pages: BTreeMap<(ObjId, usize), Vec<(Page, usize)>> = BTreeMap::new();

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

        let mut patches = Vec::new();
        for (_, (current, ordinals)) in page_edits {
            patches.push(
                ImageEdit::deleting_many(current, EditTarget::PageContent, ordinals.into_iter().collect()).into_patch(),
            );
        }
        for (form_id, (sample_page, ordinals)) in shared_form_edits {
            let target = EditTarget::Form { id: form_id, copy_as: None };
            patches.push(ImageEdit::deleting_many(sample_page, target, ordinals.into_iter().collect()).into_patch());
        }
        for (_, (current, edit_target, ordinals)) in copied_form_edits {
            patches.push(ImageEdit::deleting_many(current, edit_target, ordinals.into_iter().collect()).into_patch());
        }
        Ok((patches, dirty.into_iter().collect()))
    }

    pub(crate) fn plan_move_images_many(
        &self,
        targets: &[ImageMatch],
        dx: f64,
        dy: f64,
    ) -> Result<(Vec<(ContentPatch, Option<Matrix>)>, Vec<PageId>)> {
        let mut by_page: BTreeMap<PageId, BTreeSet<usize>> = BTreeMap::new();
        for target in targets {
            by_page.entry(target.page).or_default().insert(target.index);
        }

        let mut form_total: BTreeMap<(ObjId, usize), usize> = BTreeMap::new();
        let mut form_matched: BTreeMap<(ObjId, usize), usize> = BTreeMap::new();
        let mut planned: Vec<(Page, Option<ObjId>, usize, Vec<(usize, Vec<u8>)>, Option<Matrix>)> = Vec::new();
        let mut dirty = BTreeSet::new();

        for current in PageTree::new(&self.store).pages()? {
            let Some(selected) = by_page.get(&current.id) else {
                for placed in PlacedImage::on_page(&self.store, &current)? {
                    if let Some(form_id) = placed.scope {
                        *form_total.entry((form_id, placed.ordinal)).or_default() += 1;
                    }
                }
                continue;
            };
            let images = PlacedImage::on_page(&self.store, &current)?;
            for (index, placed) in images.iter().enumerate() {
                if let Some(form_id) = placed.scope {
                    *form_total.entry((form_id, placed.ordinal)).or_default() += 1;
                }
                if !selected.contains(&index) {
                    continue;
                }
                let edit = ImageEdit::moved_by(&self.store, &current, index, dx, dy)?;
                let (patch, form_matrix) = edit.into_patch_and_matrix();
                if let Some(form_id) = placed.scope {
                    *form_matched.entry((form_id, placed.ordinal)).or_default() += 1;
                }
                dirty.insert(current.id);
                planned.push((current.clone(), placed.scope, placed.ordinal, patch.replacements, form_matrix));
            }
        }

        let mut partial_forms: BTreeSet<ObjId> = BTreeSet::new();
        for ((form_id, ordinal), matched_count) in &form_matched {
            let total_count = form_total.get(&(*form_id, *ordinal)).copied().unwrap_or(0);
            if *matched_count < total_count {
                partial_forms.insert(*form_id);
            }
        }

        let mut patches = Vec::new();
        for (current, scope, _, replacements, form_matrix) in planned {
            let target = match scope {
                None => EditTarget::PageContent,
                Some(form_id) if !partial_forms.contains(&form_id) => EditTarget::Form { id: form_id, copy_as: None },
                Some(form_id) => EditTarget::for_scope(&self.store, &current, Some(form_id))?,
            };
            patches.push((ContentPatch { page: current, target, replacements, appended: None }, form_matrix));
        }
        Ok((patches, dirty.into_iter().collect()))
    }
}
