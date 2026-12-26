use std::collections::{BTreeMap, BTreeSet};

use crate::edit::content_patch::{ContentPatch, EditTarget};
use crate::edit::fallback_font::FallbackGlyphs;
use crate::edit::page_text::PageText;
use crate::edit::paragraph_planner::{ParagraphEdit, ParagraphPlanner};
use crate::edit::text_style::{StyleChange, TextStyle};
use crate::error::{Error, Result};
use crate::fonts::{FontCache, FontLibrary};
use crate::pages::{Page, PageId, PageTree};
use crate::store::{ObjectStore, Transaction};
use crate::syntax::{Name, ObjId, Object};
use crate::text::{LayoutLine, split_graphemes};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TextReplaceMode {
    Full { to: String },
    Substring { find: String, to: String, case_sensitive: bool },
    Pattern { template: String },
    ExactPerTarget,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum TextAnchor {
    Auto,
    #[default]
    Left,
    Center,
    Right,
}

#[derive(Clone, Debug)]
pub struct BulkTextTarget {
    pub page: PageId,
    pub lines: Vec<usize>,
    pub replacement_text: Option<String>,
}

#[derive(Clone, Debug, Default)]
pub struct BulkTextEdit {
    pub targets: Vec<BulkTextTarget>,
    pub replace: Option<(TextReplaceMode, TextAnchor)>,
    pub style: Option<TextStyle>,
    pub offset: Option<(f64, f64)>,
    pub width: Option<f64>,
}

#[derive(Clone, Copy)]
struct ParagraphSlice {
    start: usize,
    end: usize,
    form: Option<ObjId>,
}

pub struct BulkTextPlan {
    patches: Vec<(ContentPatch, Vec<(Name, FallbackGlyphs)>)>,
    dirty_pages: Vec<PageId>,
}

impl BulkTextPlan {
    pub fn is_empty(&self) -> bool {
        self.patches.is_empty()
    }

    pub fn dirty_pages(&self) -> &[PageId] {
        &self.dirty_pages
    }

    pub(crate) fn into_parts(self) -> (Vec<(ContentPatch, Vec<(Name, FallbackGlyphs)>)>, Vec<PageId>) {
        (self.patches, self.dirty_pages)
    }

    pub fn apply(&self, transaction: &mut Transaction) -> Result<()> {
        for (patch, fallbacks) in &self.patches {
            if patch.is_empty() {
                continue;
            }
            let page_id = patch.page.id.0;
            let mut page = transaction
                .object(page_id)?
                .as_dict()
                .cloned()
                .ok_or_else(|| Error::new("page is not a dictionary"))?;
            let mut resources = patch.page.resources.clone();
            let fonts = fallbacks
                .iter()
                .map(|(name, glyphs)| Ok::<_, Error>((name.clone(), glyphs.embed(transaction)?)))
                .collect::<Result<Vec<_>>>()?;
            patch.apply(transaction, &mut page, &mut resources, &fonts)?;
            if resources != patch.page.resources {
                page.insert("Resources", Object::Dict(resources));
            }
            transaction.put(page_id, Object::Dict(page))?;
        }
        Ok(())
    }
}

pub fn plan_bulk_text_edit(
    store: &ObjectStore,
    fonts: &FontCache,
    library: &FontLibrary,
    edit: &BulkTextEdit,
) -> Result<BulkTextPlan> {
    if edit.targets.is_empty() {
        return Ok(BulkTextPlan { patches: Vec::new(), dirty_pages: Vec::new() });
    }
    let planner = ParagraphPlanner::new(store, fonts, library);

    // Count form ordinals across EVERY page so we only edit shared forms in place when all occurrences match.
    let mut form_total: BTreeMap<(ObjId, usize), usize> = BTreeMap::new();
    let mut form_matched: BTreeMap<(ObjId, usize), usize> = BTreeMap::new();
    let mut page_lookup: BTreeMap<PageId, Page> = BTreeMap::new();

    for page in PageTree::new(store).pages()? {
        let page_text = PageText::extract(store, fonts, library, page.id)?;
        let mut seen = BTreeSet::new();
        for line in page_text.layout.lines() {
            for cluster in &line.clusters {
                for origin in &cluster.origins {
                    if let Some(form_id) = origin.form {
                        seen.insert((form_id, origin.ordinal));
                    }
                }
            }
        }
        for key in seen {
            *form_total.entry(key).or_default() += 1;
        }
        page_lookup.insert(page.id, page);
    }

    let mut page_content_replacements: BTreeMap<PageId, (Page, BTreeMap<usize, Vec<u8>>, Vec<(Name, FallbackGlyphs)>)> =
        BTreeMap::new();
    let mut form_replacements: BTreeMap<(ObjId, usize), Vec<(Page, Vec<u8>, Vec<(Name, FallbackGlyphs)>)>> =
        BTreeMap::new();
    let mut dirty = BTreeSet::new();

    let (base_dx, base_dy) = edit.offset.unwrap_or((0.0, 0.0));

    for target in &edit.targets {
        if target.lines.is_empty() {
            continue;
        }
        let Some(page_obj) = page_lookup.get(&target.page) else { continue };
        let page_text = PageText::extract(store, fonts, library, target.page)?;
        let page_width = page_obj.display_size().0;
        let slices = split_into_paragraphs(&page_text, &target.lines);
        let single_slice = slices.len() == 1;

        for slice in slices {
            let line_index = slice.start;
            let current = planner.text(target.page, line_index)?;
            let old_text: String = current.clusters.iter().map(String::as_str).collect();
            let old_lines = &page_text.layout.lines()[slice.start..slice.end];
            let old_bounds = bounds_of_lines(old_lines);
            let old_width = (old_bounds.1 - old_bounds.0).max(0.0);
            let old_center_x = (old_bounds.0 + old_bounds.1) / 2.0;

            let new_clusters = match &edit.replace {
                Some((mode, _)) => {
                    let replaced = match mode {
                        TextReplaceMode::ExactPerTarget => {
                            if single_slice {
                                target.replacement_text.clone().unwrap_or_else(|| old_text.clone())
                            } else {
                                old_text.clone()
                            }
                        }
                        TextReplaceMode::Full { to } => to.clone(),
                        TextReplaceMode::Substring { find, to, case_sensitive } => {
                            replace_substring(&old_text, find, to, *case_sensitive)
                        }
                        TextReplaceMode::Pattern { template } => apply_pattern_template(&old_text, template),
                    };
                    split_graphemes(&replaced.replace("\r\n", "\n"))
                }
                None => current.clusters.clone(),
            };

            let has_text_change = new_clusters != current.clusters;
            let has_style = edit.style.is_some();
            let has_move = base_dx.abs() > 1e-9 || base_dy.abs() > 1e-9;
            let has_width = edit.width.is_some();
            // Never touch a matched paragraph whose text, style, position, and width are unchanged.
            if !has_text_change && !has_style && !has_move && !has_width {
                continue;
            }

            let styles = match &edit.style {
                Some(style) => vec![StyleChange { start: 0, end: new_clusters.len(), style: style.clone() }],
                None => Vec::new(),
            };

            let mut paragraph_edit = ParagraphEdit::clustered(target.page, line_index, new_clusters.clone())
                .moved_by(base_dx, base_dy)
                .with_styles(styles.clone());
            if let Some(width) = edit.width {
                paragraph_edit = paragraph_edit.with_width(width);
            }

            let mut plan = planner.plan(&paragraph_edit)?;

            // Apply horizontal anchor compensation when replacing text changes its width.
            if let Some((_, anchor)) = &edit.replace
                && new_clusters != current.clusters
            {
                let new_width = plan.frame().rect.width();
                let delta_width = new_width - old_width;
                let effective_anchor = resolve_anchor(*anchor, old_center_x, page_width);
                let anchor_dx = match effective_anchor {
                    TextAnchor::Left | TextAnchor::Auto => 0.0,
                    TextAnchor::Center => -delta_width / 2.0,
                    TextAnchor::Right => -delta_width,
                };
                if anchor_dx.abs() > 0.25 {
                    let mut adjusted = ParagraphEdit::clustered(target.page, line_index, new_clusters)
                        .moved_by(base_dx + anchor_dx, base_dy)
                        .with_styles(styles);
                    if let Some(width) = edit.width {
                        adjusted = adjusted.with_width(width);
                    }
                    plan = planner.plan(&adjusted)?;
                }
            }

            if plan.is_empty() {
                continue;
            }
            let (mut patch, fallbacks) = plan.into_parts();
            match patch.target {
                EditTarget::PageContent => {
                    let entry = page_content_replacements
                        .entry(target.page)
                        .or_insert_with(|| (page_obj.clone(), BTreeMap::new(), Vec::new()));
                    let renames = merge_fallbacks(&mut entry.2, fallbacks);
                    for (ordinal, mut bytes) in patch.replacements.drain(..) {
                        apply_font_renames(&mut bytes, &renames);
                        entry.1.insert(ordinal, bytes);
                    }
                }
                EditTarget::Form { id: form_id, .. } => {
                    for (ordinal, bytes) in patch.replacements {
                        *form_matched.entry((form_id, ordinal)).or_default() += 1;
                        form_replacements.entry((form_id, ordinal)).or_default().push((
                            page_obj.clone(),
                            bytes,
                            fallbacks.clone(),
                        ));
                    }
                }
            }
            dirty.insert(target.page);
        }
    }

    let mut partial_forms = BTreeSet::new();
    for ((form_id, ordinal), matched) in &form_matched {
        let total = form_total.get(&(*form_id, *ordinal)).copied().unwrap_or(0);
        if *matched < total {
            partial_forms.insert(*form_id);
        }
    }

    let mut shared_forms: BTreeMap<ObjId, (Page, BTreeMap<usize, Vec<u8>>, Vec<(Name, FallbackGlyphs)>)> =
        BTreeMap::new();
    let mut copied_forms: BTreeMap<(PageId, ObjId), (Page, EditTarget, BTreeMap<usize, Vec<u8>>, Vec<(Name, FallbackGlyphs)>)> =
        BTreeMap::new();

    for ((form_id, ordinal), entries) in form_replacements {
        if !partial_forms.contains(&form_id)
            && let Some((sample, first_bytes, first_fallbacks)) = entries.first()
            && entries.iter().all(|(_, bytes, _)| bytes == first_bytes)
        {
            let entry = shared_forms
                .entry(form_id)
                .or_insert_with(|| (sample.clone(), BTreeMap::new(), Vec::new()));
            let renames = merge_fallbacks(&mut entry.2, first_fallbacks.clone());
            let mut bytes = first_bytes.clone();
            apply_font_renames(&mut bytes, &renames);
            entry.1.insert(ordinal, bytes);
            continue;
        }
        for (page, mut bytes, fallbacks) in entries {
            let target = EditTarget::for_scope(store, &page, Some(form_id))?;
            let entry = copied_forms
                .entry((page.id, form_id))
                .or_insert_with(|| (page, target, BTreeMap::new(), Vec::new()));
            let renames = merge_fallbacks(&mut entry.3, fallbacks);
            apply_font_renames(&mut bytes, &renames);
            entry.2.insert(ordinal, bytes);
        }
    }

    let mut patches = Vec::new();
    for (_, (page, replacements, fallbacks)) in page_content_replacements {
        patches.push((
            ContentPatch {
                page,
                target: EditTarget::PageContent,
                replacements: replacements.into_iter().collect(),
                appended: None,
            },
            fallbacks,
        ));
    }
    for (form_id, (sample, replacements, fallbacks)) in shared_forms {
        patches.push((
            ContentPatch {
                page: sample,
                target: EditTarget::Form { id: form_id, copy_as: None },
                replacements: replacements.into_iter().collect(),
                appended: None,
            },
            fallbacks,
        ));
    }
    for (_, (page, target, replacements, fallbacks)) in copied_forms {
        patches.push((
            ContentPatch {
                page,
                target,
                replacements: replacements.into_iter().collect(),
                appended: None,
            },
            fallbacks,
        ));
    }

    Ok(BulkTextPlan { patches, dirty_pages: dirty.into_iter().collect() })
}

fn merge_fallbacks(
    dest: &mut Vec<(Name, FallbackGlyphs)>,
    incoming: Vec<(Name, FallbackGlyphs)>,
) -> Vec<(Name, Name)> {
    let mut renames = Vec::new();
    for (name, glyphs) in incoming {
        if let Some((existing_name, existing_glyphs)) =
            dest.iter_mut().find(|(_, existing)| existing.can_merge(&glyphs))
        {
            existing_glyphs.merge_from(&glyphs);
            if *existing_name != name {
                renames.push((name, existing_name.clone()));
            }
            continue;
        }
        if dest.iter().any(|(existing, _)| existing == &name) {
            let mut suffix = 0usize;
            let unique = loop {
                let candidate = Name::new(format!("TfBulk{suffix}"));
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
                let boundary = after.is_none_or(|b| matches!(b, b' ' | b'\n' | b'\r' | b'\t' | b'/' | b'[' | b']' | b'<' | b'>' | b'(' | b')'));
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

fn form_of(line: &LayoutLine) -> Option<ObjId> {
    line.clusters.iter().flat_map(|cluster| &cluster.origins).next().and_then(|origin| origin.form)
}

fn split_into_paragraphs(page_text: &PageText, line_indices: &[usize]) -> Vec<ParagraphSlice> {
    let mut sorted: Vec<usize> = line_indices.to_vec();
    sorted.sort_unstable();
    sorted.dedup();

    let all = page_text.layout.lines();
    let mut slices: Vec<ParagraphSlice> = Vec::new();
    for idx in sorted {
        let Some(line) = all.get(idx) else { continue };
        let form = form_of(line);
        if let Some(last) = slices.last_mut()
            && idx == last.end
            && form == last.form
            && all[last.start].paragraph == line.paragraph
            && all[last.start].angle == line.angle
        {
            last.end = idx + 1;
        } else {
            slices.push(ParagraphSlice { start: idx, end: idx + 1, form });
        }
    }
    slices
}

fn bounds_of_lines(lines: &[LayoutLine]) -> (f64, f64) {
    let left = lines.iter().map(LayoutLine::left).fold(f64::INFINITY, f64::min);
    let right = lines.iter().map(LayoutLine::right).fold(f64::NEG_INFINITY, f64::max);
    if left.is_finite() && right.is_finite() { (left, right) } else { (0.0, 0.0) }
}

fn resolve_anchor(anchor: TextAnchor, center_x: f64, page_width: f64) -> TextAnchor {
    match anchor {
        TextAnchor::Auto => {
            if center_x < page_width * 0.35 {
                TextAnchor::Left
            } else if center_x > page_width * 0.65 {
                TextAnchor::Right
            } else {
                TextAnchor::Center
            }
        }
        explicit => explicit,
    }
}

fn replace_substring(source: &str, find: &str, to: &str, case_sensitive: bool) -> String {
    if find.is_empty() {
        return source.to_string();
    }
    if case_sensitive {
        return source.replace(find, to);
    }
    let hay_lower = source.to_lowercase();
    let needle_lower = find.to_lowercase();
    if hay_lower.len() != source.len() {
        return source.replace(find, to);
    }
    let mut out = String::with_capacity(source.len());
    let mut cursor = 0;
    while let Some(pos) = hay_lower[cursor..].find(&needle_lower) {
        let start = cursor + pos;
        let end = start + needle_lower.len();
        out.push_str(&source[cursor..start]);
        out.push_str(to);
        cursor = end;
    }
    out.push_str(&source[cursor..]);
    out
}

fn apply_pattern_template(source: &str, template: &str) -> String {
    let captures = extract_digit_runs(source);
    let mut out = String::with_capacity(template.len() + 8);
    let mut capture_idx = 0;
    for ch in template.chars() {
        if ch == '#' {
            if let Some(val) = captures.get(capture_idx) {
                out.push_str(val);
                capture_idx += 1;
            } else {
                out.push('#');
            }
        } else {
            out.push(ch);
        }
    }
    out
}

fn extract_digit_runs(source: &str) -> Vec<String> {
    let mut runs = Vec::new();
    let mut current = String::new();
    for ch in source.chars() {
        if ch.is_ascii_digit() {
            current.push(ch);
        } else if !current.is_empty() {
            runs.push(std::mem::take(&mut current));
        }
    }
    if !current.is_empty() {
        runs.push(current);
    }
    runs
}
