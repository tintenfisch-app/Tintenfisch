use std::collections::{BTreeMap, BTreeSet, HashSet};

use crate::content::{ContentWriter, Drawings, PathDraw};
use crate::edit::content_patch::{ContentPatch, EditTarget};
use crate::edit::glyph_encoder::GlyphEncoder;
use crate::edit::page_text::PageText;
use crate::edit::paragraph_source::ParagraphSource;
use crate::edit::record_edits::RecordEdits;
use crate::edit::show_writer::ShowWriter;
use crate::edit::text_style::ClusterStyle;
use crate::error::{Error, Result};
use crate::fonts::{FontCache, FontLibrary};
use crate::geometry::Rect;
use crate::page_images::PlacedImage;
use crate::pages::{Page, PageId, PageTree};
use crate::render::DisplaySpace;
use crate::store::{ObjectStore, Transaction};
use crate::syntax::{ObjId, Object};
use crate::text::{GlyphOrigin, LayoutLine, ShowRecord, TextBox, to_display_space};

const PATTERN_Y_TOLERANCE_PT: f64 = 16.0;
const PATTERN_Y_TOLERANCE_SHARE: f64 = 0.05;
const FOOTER_BAND_PAD_PT: f64 = 4.0;
const RULE_MAX_THICKNESS_PT: f64 = 3.0;
const RULE_BAND_PAD_MAX_PT: f64 = 4.0;
const IMAGE_BAND_PAD_PT: f64 = 2.0;
const MIN_BAND_HEIGHT_PT: f64 = 8.0;
const ANGLE_TOLERANCE: f64 = 0.05;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TextMatchMode {
    Exact,
    Pattern,
    FooterBand,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct TextMatchOptions {
    pub margin_pt: Option<f64>,
    pub include_rules: bool,
    pub include_images: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct TextMatch {
    pub page: PageId,
    pub lines: Vec<usize>,
    pub frame: TextBox,
    pub text: String,
    pub raw_text: String,
    pub style: Option<ClusterStyle>,
    pub rule_count: usize,
    pub image_count: usize,
    pub band_height: Option<f64>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct TextMatchTarget {
    pub page: PageId,
    pub lines: Vec<usize>,
    pub include_rules: bool,
    pub include_images: bool,
    pub band_height: Option<f64>,
}

#[derive(Clone, Copy)]
pub(crate) struct ParagraphRange {
    pub start: usize,
    pub end: usize,
    pub angle: f64,
}

pub struct TextMatcher<'a> {
    store: &'a ObjectStore,
    fonts: &'a FontCache,
    library: &'a FontLibrary,
}

impl<'a> TextMatcher<'a> {
    pub fn new(store: &'a ObjectStore, fonts: &'a FontCache, library: &'a FontLibrary) -> Self {
        Self { store, fonts, library }
    }

    pub fn paragraph_info(&self, page_id: PageId, line: usize) -> Result<TextMatch> {
        let source_text = PageText::extract(self.store, self.fonts, self.library, page_id)?;
        let range = paragraph_containing(&source_text, line)?;
        let lines = &source_text.layout.lines()[range.start..range.end];
        let raw_text = paragraph_text(lines);
        Ok(TextMatch {
            page: page_id,
            lines: (range.start..range.end).collect(),
            frame: paragraph_frame(lines, range.angle),
            text: truncate_preview(&raw_text),
            raw_text: self.paragraph_raw_text(&source_text, range.start, lines),
            style: first_style_of_lines(&source_text, lines),
            rule_count: 0,
            image_count: 0,
            band_height: None,
        })
    }

    pub fn page_paragraphs(&self, page_id: PageId) -> Result<Vec<TextMatch>> {
        let source_text = PageText::extract(self.store, self.fonts, self.library, page_id)?;
        let all_lines = source_text.layout.lines();
        let mut out = Vec::new();
        for range in paragraph_ranges(&source_text) {
            let lines = &all_lines[range.start..range.end];
            let raw_text = paragraph_text(lines);
            if normalize_text(&raw_text).is_empty() {
                continue;
            }
            out.push(TextMatch {
                page: page_id,
                lines: (range.start..range.end).collect(),
                frame: paragraph_frame(lines, range.angle),
                text: truncate_preview(&raw_text),
                raw_text: self.paragraph_raw_text(&source_text, range.start, lines),
                style: first_style_of_lines(&source_text, lines),
                rule_count: 0,
                image_count: 0,
                band_height: None,
            });
        }
        Ok(out)
    }

    pub fn find(
        &self,
        page_id: PageId,
        line: usize,
        mode: TextMatchMode,
        options: TextMatchOptions,
    ) -> Result<Vec<TextMatch>> {
        let source_text = PageText::extract(self.store, self.fonts, self.library, page_id)?;
        let source_range = paragraph_containing(&source_text, line)?;
        let source_lines = &source_text.layout.lines()[source_range.start..source_range.end];
        let source_display = display_bounds_of_lines(source_lines);
        let source_height = source_text.page.display_size().1;
        let source_text_str = paragraph_text(source_lines);
        let source_norm = normalize_text(&source_text_str);
        let source_pattern = pattern_of(&source_norm);
        let source_from_bottom = (source_height - source_display.y0).max(0.0);
        let source_is_footer = lines_are_footer_artifact(&source_text, source_lines);
        let band_height = options.margin_pt.unwrap_or(source_from_bottom + FOOTER_BAND_PAD_PT).max(MIN_BAND_HEIGHT_PT);

        let mut matches = Vec::new();
        for current in PageTree::new(self.store).pages()? {
            let page_text = PageText::extract(self.store, self.fonts, self.library, current.id)?;
            let page_height = page_text.page.display_size().1;
            let all_lines = page_text.layout.lines();
            match mode {
                TextMatchMode::Exact | TextMatchMode::Pattern => {
                    for range in paragraph_ranges(&page_text) {
                        let lines = &all_lines[range.start..range.end];
                        let raw_text = paragraph_text(lines);
                        let norm = normalize_text(&raw_text);
                        if norm.is_empty() {
                            continue;
                        }
                        let matched = match mode {
                            TextMatchMode::Exact => norm == source_norm,
                            TextMatchMode::Pattern => {
                                let same_pattern = pattern_of(&norm) == source_pattern;
                                let display = display_bounds_of_lines(lines);
                                let from_bottom = (page_height - display.y0).max(0.0);
                                let tol = PATTERN_Y_TOLERANCE_PT.max(page_height * PATTERN_Y_TOLERANCE_SHARE);
                                let near_y = (from_bottom - source_from_bottom).abs() <= tol;
                                let both_footer = source_is_footer && lines_are_footer_artifact(&page_text, lines);
                                let same_angle = (range.angle - source_range.angle).abs() <= ANGLE_TOLERANCE;
                                (both_footer && same_pattern) || (same_pattern && near_y && same_angle)
                            }
                            TextMatchMode::FooterBand => unreachable!(),
                        };
                        if !matched {
                            continue;
                        }
                        let frame = paragraph_frame(lines, range.angle);
                        matches.push(TextMatch {
                            page: current.id,
                            lines: (range.start..range.end).collect(),
                            frame,
                            text: truncate_preview(&raw_text),
                            raw_text: self.paragraph_raw_text(&page_text, range.start, lines),
                            style: first_style_of_lines(&page_text, lines),
                            rule_count: 0,
                            image_count: 0,
                            band_height: None,
                        });
                    }
                }
                TextMatchMode::FooterBand => {
                    let band_top = (page_height - band_height).max(0.0);
                    let matched_indices: Vec<usize> = all_lines
                        .iter()
                        .enumerate()
                        .filter(|(_, candidate)| {
                            let is_artifact = line_is_footer_artifact(&page_text, candidate);
                            let display = display_bounds_of_line(candidate);
                            let in_band = display.y0 >= band_top - FOOTER_BAND_PAD_PT
                                && display.y1 <= page_height + FOOTER_BAND_PAD_PT
                                && (candidate.angle - source_range.angle).abs() <= ANGLE_TOLERANCE;
                            (source_is_footer && is_artifact) || in_band
                        })
                        .map(|(index, _)| index)
                        .collect();

                    let rule_count = if options.include_rules {
                        footer_rules(self.store, &current, band_top, page_height)?.len()
                    } else {
                        0
                    };
                    let image_count = if options.include_images {
                        footer_images(self.store, &current, band_top, page_height)?.len()
                    } else {
                        0
                    };

                    if matched_indices.is_empty() && rule_count == 0 && image_count == 0 {
                        continue;
                    }

                    let matched_lines: Vec<&LayoutLine> = matched_indices.iter().map(|&idx| &all_lines[idx]).collect();
                    let frame = if matched_lines.is_empty() {
                        TextBox { rect: Rect::new(0.0, band_top, current.display_size().0, page_height), angle: 0.0 }
                    } else {
                        let rect = matched_lines
                            .iter()
                            .map(|line| display_bounds_of_line(line))
                            .reduce(union_rect)
                            .expect("non-empty matched lines");
                        TextBox { rect, angle: 0.0 }
                    };
                    let preview = if matched_lines.is_empty() {
                        String::from("(footer artwork)")
                    } else {
                        truncate_preview(&matched_lines.iter().map(|line| line_text(line)).collect::<Vec<_>>().join(" | "))
                    };
                    let band_raw = matched_lines.iter().map(|line| line_text(line)).collect::<Vec<_>>().join("\n");
                    let band_style = if matched_lines.is_empty() {
                        None
                    } else {
                        first_style_of_lines(&page_text, &[matched_lines[0].clone()])
                    };
                    matches.push(TextMatch {
                        page: current.id,
                        lines: matched_indices,
                        frame,
                        text: preview,
                        raw_text: band_raw,
                        style: band_style,
                        rule_count,
                        image_count,
                        band_height: Some(band_height),
                    });
                }
            }
        }
        Ok(matches)
    }

    fn paragraph_raw_text(&self, page_text: &PageText, start_line: usize, lines: &[LayoutLine]) -> String {
        let mut encoder = GlyphEncoder::new(self.library, HashSet::new());
        if let Ok(source) = ParagraphSource::new(page_text, start_line, &mut encoder) {
            return source.items.into_iter().map(|item| item.text).collect();
        }
        lines.iter().map(line_text).collect::<Vec<_>>().join("\n")
    }

    pub fn plan_deletions(&self, targets: &[TextMatchTarget]) -> Result<(Vec<ContentPatch>, Vec<PageId>)> {
        let mut by_page: BTreeMap<PageId, Vec<&TextMatchTarget>> = BTreeMap::new();
        for target in targets {
            by_page.entry(target.page).or_default().push(target);
        }

        let mut form_total: BTreeMap<(ObjId, usize), usize> = BTreeMap::new();
        let mut form_matched: BTreeMap<(ObjId, usize), usize> = BTreeMap::new();
        let mut page_content_edits: BTreeMap<PageId, (Page, BTreeMap<usize, Vec<u8>>)> = BTreeMap::new();
        let mut form_edits: BTreeMap<(ObjId, usize), Vec<(Page, Vec<u8>)>> = BTreeMap::new();
        let mut dirty = BTreeSet::new();

        let any_drawings = targets
            .iter()
            .any(|target| target.band_height.is_some() && (target.include_rules || target.include_images));

        let all_pages = PageTree::new(self.store).pages()?;
        for current in &all_pages {
            let page_text = PageText::extract(self.store, self.fonts, self.library, current.id)?;
            let all_lines = page_text.layout.lines();
            let page_targets = by_page.get(&current.id);

            // Count every text ordinal inside a form across all pages so we only edit shared forms
            // in place when every occurrence of every edited ordinal in that form is removed.
            let mut seen_form_ordinals: HashSet<(ObjId, usize)> = HashSet::new();
            for line in all_lines {
                for cluster in &line.clusters {
                    for origin in &cluster.origins {
                        if let Some(form_id) = origin.form {
                            seen_form_ordinals.insert((form_id, origin.ordinal));
                        }
                    }
                }
            }

            let drawings = if any_drawings { Some(Drawings::of(self.store, current)?) } else { None };
            if let Some(drawings) = &drawings {
                for path in &drawings.paths {
                    if let Some(form_id) = path.scope {
                        for &ordinal in &path.ordinals {
                            seen_form_ordinals.insert((form_id, ordinal));
                        }
                    }
                }
                for image in &drawings.images {
                    if let Some(form_id) = image.scope {
                        seen_form_ordinals.insert((form_id, image.ordinal));
                    }
                }
            }
            for key in seen_form_ordinals {
                *form_total.entry(key).or_default() += 1;
            }

            let Some(page_targets) = page_targets else { continue };

            let mut deleted_origins: HashSet<GlyphOrigin> = HashSet::new();
            let mut deleted_non_text: BTreeSet<(Option<ObjId>, usize)> = BTreeSet::new();
            let page_height = current.display_size().1;

            for target in page_targets {
                for &line_index in &target.lines {
                    let Some(line) = all_lines.get(line_index) else { continue };
                    for cluster in &line.clusters {
                        deleted_origins.extend(cluster.origins.iter().copied());
                    }
                }
                if let Some(band_height) = target.band_height {
                    let band_top = (page_height - band_height).max(0.0);
                    if target.include_rules {
                        for path in footer_rules(self.store, current, band_top, page_height)? {
                            for ordinal in path.ordinals {
                                deleted_non_text.insert((path.scope, ordinal));
                            }
                        }
                    }
                    if target.include_images {
                        for image in footer_images(self.store, current, band_top, page_height)? {
                            deleted_non_text.insert((image.scope, image.ordinal));
                        }
                    }
                }
            }

            if deleted_origins.is_empty() && deleted_non_text.is_empty() {
                continue;
            }

            let mut by_scope: BTreeMap<Option<ObjId>, RecordEdits> = BTreeMap::new();
            for origin in deleted_origins {
                by_scope.entry(origin.form).or_default().delete(origin);
            }

            let mut page_touched = false;
            for (scope, edits) in by_scope {
                for ordinal in edits.touched() {
                    let record = page_text.record(scope, ordinal)?;
                    let replacement = rewrite_deleted_record(record, &edits);
                    match scope {
                        None => {
                            page_content_edits
                                .entry(current.id)
                                .or_insert_with(|| (current.clone(), BTreeMap::new()))
                                .1
                                .insert(ordinal, replacement);
                        }
                        Some(form_id) => {
                            if page_text.draws_repeatedly(form_id) {
                                return Err(Error::unsupported("this form XObject is drawn more than once on the page"));
                            }
                            *form_matched.entry((form_id, ordinal)).or_default() += 1;
                            form_edits.entry((form_id, ordinal)).or_default().push((current.clone(), replacement));
                        }
                    }
                    page_touched = true;
                }
            }

            for (scope, ordinal) in deleted_non_text {
                match scope {
                    None => {
                        page_content_edits
                            .entry(current.id)
                            .or_insert_with(|| (current.clone(), BTreeMap::new()))
                            .1
                            .insert(ordinal, Vec::new());
                    }
                    Some(form_id) => {
                        if page_text.draws_repeatedly(form_id) {
                            return Err(Error::unsupported("this form XObject is drawn more than once on the page"));
                        }
                        *form_matched.entry((form_id, ordinal)).or_default() += 1;
                        form_edits.entry((form_id, ordinal)).or_default().push((current.clone(), Vec::new()));
                    }
                }
                page_touched = true;
            }

            if page_touched {
                dirty.insert(current.id);
            }
        }

        let mut partial_forms: BTreeSet<ObjId> = BTreeSet::new();
        for ((form_id, ordinal), matched_count) in &form_matched {
            let total_count = form_total.get(&(*form_id, *ordinal)).copied().unwrap_or(0);
            if *matched_count < total_count {
                partial_forms.insert(*form_id);
            }
        }

        let mut shared_form_patches: BTreeMap<ObjId, (Page, BTreeMap<usize, Vec<u8>>)> = BTreeMap::new();
        let mut copied_form_patches: BTreeMap<(PageId, ObjId), (Page, EditTarget, BTreeMap<usize, Vec<u8>>)> =
            BTreeMap::new();

        for ((form_id, ordinal), entries) in form_edits {
            if !partial_forms.contains(&form_id) {
                if let Some((sample_page, replacement)) = entries.first() {
                    let all_same = entries.iter().all(|(_, bytes)| bytes == replacement);
                    if all_same {
                        shared_form_patches
                            .entry(form_id)
                            .or_insert_with(|| (sample_page.clone(), BTreeMap::new()))
                            .1
                            .insert(ordinal, replacement.clone());
                        continue;
                    }
                }
            }
            for (page, replacement) in entries {
                let target = EditTarget::for_scope(self.store, &page, Some(form_id))?;
                copied_form_patches
                    .entry((page.id, form_id))
                    .or_insert_with(|| (page, target, BTreeMap::new()))
                    .2
                    .insert(ordinal, replacement);
            }
        }

        let mut patches = Vec::new();
        for (_, (page, replacements)) in page_content_edits {
            patches.push(ContentPatch {
                page,
                target: EditTarget::PageContent,
                replacements: replacements.into_iter().collect(),
                appended: None,
            });
        }
        for (form_id, (sample_page, replacements)) in shared_form_patches {
            patches.push(ContentPatch {
                page: sample_page,
                target: EditTarget::Form { id: form_id, copy_as: None },
                replacements: replacements.into_iter().collect(),
                appended: None,
            });
        }
        for (_, (page, target, replacements)) in copied_form_patches {
            patches.push(ContentPatch {
                page,
                target,
                replacements: replacements.into_iter().collect(),
                appended: None,
            });
        }

        Ok((patches, dirty.into_iter().collect()))
    }
}

pub fn apply_text_patches(patches: &[ContentPatch], transaction: &mut Transaction) -> Result<()> {
    for patch in patches {
        if patch.is_empty() {
            continue;
        }
        let page_id = patch.page.id.0;
        let mut page =
            transaction.object(page_id)?.as_dict().cloned().ok_or_else(|| Error::new("page is not a dictionary"))?;
        let mut resources = patch.page.resources.clone();
        patch.apply(transaction, &mut page, &mut resources, &[])?;
        if resources != patch.page.resources {
            page.insert("Resources", Object::Dict(resources));
        }
        transaction.put(page_id, Object::Dict(page))?;
    }
    Ok(())
}

fn rewrite_deleted_record(record: &ShowRecord, edits: &RecordEdits) -> Vec<u8> {
    if let Some(font) = &record.font_name {
        return ShowWriter::new(record, font).rewrite(record, &edits.glyphs(record), None);
    }
    let mut writer = ContentWriter::new();
    match record.operator.as_str() {
        "'" => {
            writer.operation("T*", &[]);
        }
        "\"" => {
            writer.operation("Tw", &[Object::Real(record.state.word_spacing)]);
            writer.operation("Tc", &[Object::Real(record.state.char_spacing)]);
            writer.operation("T*", &[]);
        }
        _ => {}
    }
    let unit = record.state.size * record.state.horizontal_scale;
    if record.end.abs() > 1e-9 && unit.abs() > f64::EPSILON {
        writer.operation("TJ", &[Object::Array(vec![Object::Real(-record.end * 1000.0 / unit)])]);
    }
    writer.finish()
}

fn form_of(line: &LayoutLine) -> Option<ObjId> {
    line.clusters.iter().flat_map(|cluster| &cluster.origins).next().and_then(|origin| origin.form)
}

pub(crate) fn paragraph_ranges(text: &PageText) -> Vec<ParagraphRange> {
    let lines = text.layout.lines();
    let mut ranges = Vec::new();
    let mut start = 0;
    while start < lines.len() {
        let first = &lines[start];
        let first_form = form_of(first);
        let mut end = start + 1;
        while end < lines.len() {
            let candidate = &lines[end];
            if candidate.paragraph != first.paragraph
                || candidate.angle != first.angle
                || form_of(candidate) != first_form
            {
                break;
            }
            end += 1;
        }
        ranges.push(ParagraphRange { start, end, angle: first.angle });
        start = end;
    }
    ranges
}

fn paragraph_containing(text: &PageText, line: usize) -> Result<ParagraphRange> {
    paragraph_ranges(text)
        .into_iter()
        .find(|range| range.start <= line && line < range.end)
        .ok_or_else(|| Error::new("no such line"))
}

fn line_text(line: &LayoutLine) -> String {
    line.clusters.iter().map(|cluster| cluster.text.as_str()).collect()
}

pub(crate) fn paragraph_text(lines: &[LayoutLine]) -> String {
    lines.iter().map(line_text).collect::<Vec<_>>().join(" ")
}

fn first_style_of_lines(text: &PageText, lines: &[LayoutLine]) -> Option<ClusterStyle> {
    let origin = lines
        .iter()
        .flat_map(|line| &line.clusters)
        .flat_map(|cluster| &cluster.origins)
        .next()?;
    let (record, _) = text.glyph(origin).ok()?;
    Some(ClusterStyle::of(record))
}

pub(crate) fn normalize_text(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub(crate) fn pattern_of(normalized: &str) -> String {
    let tokens: Vec<String> = normalized
        .split(' ')
        .enumerate()
        .map(|(index, token)| {
            let previous = if index > 0 { normalized.split(' ').nth(index - 1) } else { None };
            let next = normalized.split(' ').nth(index + 1);
            if is_page_roman(token, previous, next) {
                return "#".to_string();
            }
            let mut out = String::with_capacity(token.len());
            let mut in_digits = false;
            for ch in token.chars() {
                if ch.is_ascii_digit() {
                    if !in_digits {
                        out.push('#');
                        in_digits = true;
                    }
                } else {
                    in_digits = false;
                    out.push(ch);
                }
            }
            out
        })
        .collect();
    tokens.join(" ")
}

fn is_page_roman(token: &str, previous: Option<&str>, next: Option<&str>) -> bool {
    let trimmed = token.trim_matches(|ch: char| matches!(ch, '.' | ',' | ':' | ';' | '(' | ')' | '[' | ']'));
    if trimmed.is_empty() || trimmed.len() > 6 || !trimmed.chars().all(|ch| matches!(ch.to_ascii_lowercase(), 'i' | 'v' | 'x' | 'l' | 'c')) {
        return false;
    }
    let after_page = previous.is_some_and(|prev| {
        let lower = prev.to_ascii_lowercase();
        matches!(lower.as_str(), "page" | "pg" | "pg." | "p." | "of")
    });
    let before_of = next.is_some_and(|nxt| nxt.eq_ignore_ascii_case("of"));
    after_page || before_of
}

fn truncate_preview(text: &str) -> String {
    let trimmed = normalize_text(text);
    const MAX_CHARS: usize = 80;
    if trimmed.chars().count() <= MAX_CHARS {
        return trimmed;
    }
    let mut out: String = trimmed.chars().take(MAX_CHARS - 1).collect();
    out.push('…');
    out
}

fn display_bounds_of_line(line: &LayoutLine) -> Rect {
    let rect = line.bounds();
    let corners = [(rect.x0, rect.y0), (rect.x1, rect.y0), (rect.x1, rect.y1), (rect.x0, rect.y1)]
        .map(|point| to_display_space(line.angle, point));
    let x0 = corners.iter().map(|point| point.0).fold(f64::INFINITY, f64::min);
    let y0 = corners.iter().map(|point| point.1).fold(f64::INFINITY, f64::min);
    let x1 = corners.iter().map(|point| point.0).fold(f64::NEG_INFINITY, f64::max);
    let y1 = corners.iter().map(|point| point.1).fold(f64::NEG_INFINITY, f64::max);
    Rect::new(x0, y0, x1, y1)
}

pub(crate) fn display_bounds_of_lines(lines: &[LayoutLine]) -> Rect {
    lines.iter().map(display_bounds_of_line).reduce(union_rect).unwrap_or(Rect::new(0.0, 0.0, 0.0, 0.0))
}

fn paragraph_frame(lines: &[LayoutLine], angle: f64) -> TextBox {
    let rect = lines.iter().map(LayoutLine::bounds).reduce(union_rect).unwrap_or(Rect::new(0.0, 0.0, 0.0, 0.0));
    TextBox { rect, angle }
}

fn union_rect(a: Rect, b: Rect) -> Rect {
    Rect::new(a.x0.min(b.x0), a.y0.min(b.y0), a.x1.max(b.x1), a.y1.max(b.y1))
}

fn line_is_footer_artifact(text: &PageText, line: &LayoutLine) -> bool {
    let mut saw_origin = false;
    for origin in line.clusters.iter().flat_map(|cluster| &cluster.origins) {
        saw_origin = true;
        if let Ok((record, _)) = text.glyph(origin)
            && !record.is_footer
        {
            return false;
        }
    }
    saw_origin
}

fn lines_are_footer_artifact(text: &PageText, lines: &[LayoutLine]) -> bool {
    !lines.is_empty() && lines.iter().all(|line| line_is_footer_artifact(text, line))
}

fn footer_rules(store: &ObjectStore, page: &Page, band_top: f64, page_height: f64) -> Result<Vec<PathDraw>> {
    let to_display = DisplaySpace::of(page)?.user_to_display();
    let drawings = Drawings::of(store, page)?;
    Ok(drawings
        .paths
        .into_iter()
        .filter(|path| {
            if path.points.is_empty() {
                return false;
            }
            let pad = path.reach.min(RULE_BAND_PAD_MAX_PT);
            let ys: Vec<f64> = path.points.iter().map(|&(x, y)| to_display.apply(x, y).1).collect();
            let min_y = ys.iter().copied().fold(f64::INFINITY, f64::min);
            let max_y = ys.iter().copied().fold(f64::NEG_INFINITY, f64::max);
            max_y - min_y <= RULE_MAX_THICKNESS_PT
                && min_y >= band_top - pad
                && max_y <= page_height + pad
        })
        .collect())
}

fn footer_images(store: &ObjectStore, page: &Page, band_top: f64, page_height: f64) -> Result<Vec<PlacedImage>> {
    Ok(PlacedImage::on_page(store, page)?
        .into_iter()
        .filter(|placed| {
            let frame = &placed.frame;
            let (cos, sin) = (frame.angle.cos(), frame.angle.sin());
            let corners = [
                (frame.x, frame.y),
                (frame.x + frame.width * cos, frame.y + frame.width * sin),
                (frame.x - frame.height * sin, frame.y + frame.height * cos),
                (
                    frame.x + frame.width * cos - frame.height * sin,
                    frame.y + frame.width * sin + frame.height * cos,
                ),
            ];
            corners.iter().all(|&(_, y)| y >= band_top - IMAGE_BAND_PAD_PT && y <= page_height + IMAGE_BAND_PAD_PT)
        })
        .collect())
}
