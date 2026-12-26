use crate::support;

use support::rendering::library;
use support::synthetic_pdf::{Row, SyntheticPdf};
use tintenfisch::document::Document;
use tintenfisch::edit::{
    BulkTextEdit, BulkTextTarget, TextAnchor, TextMatchMode, TextMatchOptions, TextMatchTarget, TextReplaceMode,
    TextStyle,
};
use tintenfisch::fonts::FontLibrary;
use tintenfisch::pages::PageId;
use tintenfisch::text::LayoutLine;

struct Desk {
    document: Document,
    library: FontLibrary,
    pages: Vec<PageId>,
}

impl Desk {
    fn open(bytes: Vec<u8>) -> Self {
        let library = library();
        let document = Document::open(bytes, "").unwrap();
        let pages = document.view(&library).pages().unwrap().iter().map(|page| page.id).collect();
        Self { document, library, pages }
    }

    fn lines(&self, page: usize) -> Vec<String> {
        self.document
            .view(&self.library)
            .text_layout(self.pages[page])
            .unwrap()
            .lines()
            .iter()
            .map(line_text)
            .collect()
    }

    fn line_index(&self, page: usize, needle: &str) -> usize {
        self.lines(page)
            .iter()
            .position(|text| text.contains(needle))
            .unwrap_or_else(|| panic!("no line containing {needle:?} in {:?}", self.lines(page)))
    }
}

fn line_text(line: &LayoutLine) -> String {
    line.clusters.iter().map(|cluster| cluster.text.as_str()).collect()
}

fn multi_page_pdf(contents: &[&str]) -> Vec<u8> {
    let mut pdf = SyntheticPdf::new("1.4");
    pdf.object(1, 0, "<< /Type /Catalog /Pages 2 0 R >>");
    let kids: Vec<String> = (0..contents.len()).map(|i| format!("{} 0 R", 4 + i * 2)).collect();
    pdf.object(2, 0, &format!("<< /Type /Pages /Kids [{}] /Count {} >>", kids.join(" "), contents.len()));
    pdf.object(3, 0, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
    let mut rows = vec![(0, Row::Free(65535))];
    for id in 1..=3 {
        rows.push((id, Row::InUse(id)));
    }
    for (i, stream_body) in contents.iter().enumerate() {
        let page_id = 4 + i as u32 * 2;
        let content_id = page_id + 1;
        pdf.object(
            page_id,
            0,
            &format!(
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 3 0 R >> >> /Contents {content_id} 0 R >>"
            ),
        );
        pdf.stream(content_id, "", stream_body.as_bytes());
        rows.push((page_id, Row::InUse(page_id)));
        rows.push((content_id, Row::InUse(content_id)));
    }
    let size = 4 + contents.len() as u32 * 2;
    let start = pdf.xref_table(&rows, &format!("<< /Size {size} /Root 1 0 R >>"));
    pdf.startxref(start).finish()
}

fn shared_form_footer_pdf() -> Vec<u8> {
    let mut pdf = SyntheticPdf::new("1.4");
    pdf.object(1, 0, "<< /Type /Catalog /Pages 2 0 R >>");
    pdf.object(2, 0, "<< /Type /Pages /Kids [4 0 R 6 0 R] /Count 2 >>");
    pdf.object(3, 0, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
    let form_stream = b"BT /F1 9 Tf 40 30 Td (Shared Footer) Tj ET";
    pdf.stream(8, "/Type /XObject /Subtype /Form /BBox [0 0 600 80] /Resources << /Font << /F1 3 0 R >> >>", form_stream);
    for (page_id, content_id, body) in [
        (4u32, 5u32, "BT /F1 12 Tf 40 700 Td (Page One Body) Tj ET /Fm1 Do"),
        (6u32, 7u32, "BT /F1 12 Tf 40 700 Td (Page Two Body) Tj ET /Fm1 Do"),
    ] {
        pdf.object(
            page_id,
            0,
            &format!(
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 3 0 R >> /XObject << /Fm1 8 0 R >> >> /Contents {content_id} 0 R >>"
            ),
        );
        pdf.stream(content_id, "", body.as_bytes());
    }
    let mut rows = vec![(0, Row::Free(65535))];
    for id in 1..=8 {
        rows.push((id, Row::InUse(id)));
    }
    let start = pdf.xref_table(&rows, "<< /Size 9 /Root 1 0 R >>");
    pdf.startxref(start).finish()
}

#[test]
fn pattern_mode_matches_dynamic_page_numbers_and_ignores_body_text() {
    let bytes = multi_page_pdf(&[
        "BT /F1 12 Tf 40 700 Td (Body One) Tj 0 -300 Td (Page 1 of 3) Tj 0 -370 Td (Page 1 of 3) Tj ET",
        "BT /F1 12 Tf 40 700 Td (Body Two) Tj 0 -670 Td (Page 2 of 3) Tj ET",
        "BT /F1 12 Tf 40 700 Td (Body Three) Tj 0 -670 Td (Page 3 of 3) Tj ET",
    ]);
    let mut desk = Desk::open(bytes);
    let footer_line = desk
        .document
        .view(&desk.library)
        .text_layout(desk.pages[0])
        .unwrap()
        .lines()
        .iter()
        .enumerate()
        .filter(|(_, line)| line_text(line).contains("Page 1 of 3"))
        .max_by(|(_, a), (_, b)| a.baseline.total_cmp(&b.baseline))
        .unwrap()
        .0;

    let matches = desk
        .document
        .matching_text(desk.pages[0], footer_line, TextMatchMode::Pattern, TextMatchOptions::default(), &desk.library)
        .unwrap();
    assert_eq!(matches.len(), 3, "only the 3 bottom footers should match, not the body line");

    let targets: Vec<TextMatchTarget> = matches
        .into_iter()
        .map(|found| TextMatchTarget {
            page: found.page,
            lines: found.lines,
            include_rules: false,
            include_images: false,
            band_height: None,
        })
        .collect();
    let dirty = desk.document.delete_text_matches(&targets, &desk.library).unwrap();
    assert_eq!(dirty.len(), 3);
    assert_eq!(desk.lines(0), vec!["Body One", "Page 1 of 3"]);
    assert_eq!(desk.lines(1), vec!["Body Two"]);
    assert_eq!(desk.lines(2), vec!["Body Three"]);

    desk.document.undo();
    assert_eq!(desk.lines(1).len(), 2);
    assert_eq!(desk.lines(2).len(), 2);
}

#[test]
fn footer_band_removes_multi_column_footer_and_horizontal_rule_in_one_undo() {
    let bytes = multi_page_pdf(&[
        "BT /F1 12 Tf 40 700 Td (Main Body 1) Tj ET q 1 w 40 50 m 560 50 l S Q BT /F1 9 Tf 40 30 Td (Acme Corp) Tj 440 0 Td (Page 1 of 2) Tj ET",
        "BT /F1 12 Tf 40 700 Td (Main Body 2) Tj ET q 1 w 40 50 m 560 50 l S Q BT /F1 9 Tf 40 30 Td (Acme Corp) Tj 440 0 Td (Page 2 of 2) Tj ET",
    ]);
    let mut desk = Desk::open(bytes);
    let line = desk.line_index(0, "Acme Corp");
    let options = TextMatchOptions { margin_pt: Some(65.0), include_rules: true, include_images: false };
    let matches = desk
        .document
        .matching_text(desk.pages[0], line, TextMatchMode::FooterBand, options, &desk.library)
        .unwrap();
    assert_eq!(matches.len(), 2);
    assert_eq!(matches[0].rule_count, 1);
    assert_eq!(matches[1].rule_count, 1);
    assert!(matches[0].text.contains("Acme Corp") && matches[0].text.contains("Page 1 of 2"));

    let targets: Vec<TextMatchTarget> = matches
        .into_iter()
        .map(|found| TextMatchTarget {
            page: found.page,
            lines: found.lines,
            include_rules: true,
            include_images: false,
            band_height: found.band_height,
        })
        .collect();
    let dirty = desk.document.delete_text_matches(&targets, &desk.library).unwrap();
    assert_eq!(dirty.len(), 2);
    assert_eq!(desk.lines(0), vec!["Main Body 1"]);
    assert_eq!(desk.lines(1), vec!["Main Body 2"]);

    let page0 = desk.document.view(&desk.library).page(desk.pages[0]).unwrap();
    let drawings = tintenfisch::content::Drawings::of(desk.document.store(), &page0).unwrap();
    assert!(drawings.paths.is_empty(), "the horizontal footer rule should be removed");

    desk.document.undo();
    assert!(desk.lines(0).iter().any(|text| text.contains("Acme Corp")));
    assert!(desk.lines(1).iter().any(|text| text.contains("Page 2 of 2")));
}

#[test]
fn deleting_shared_form_footer_on_one_page_leaves_the_other_page_untouched() {
    let mut desk = Desk::open(shared_form_footer_pdf());
    let line = desk.line_index(0, "Shared Footer");
    let matches = desk
        .document
        .matching_text(desk.pages[0], line, TextMatchMode::Exact, TextMatchOptions::default(), &desk.library)
        .unwrap();
    assert_eq!(matches.len(), 2);

    // Delete ONLY on page 1 (simulate user unchecking page 2).
    let target = TextMatchTarget {
        page: matches[0].page,
        lines: matches[0].lines.clone(),
        include_rules: false,
        include_images: false,
        band_height: None,
    };
    let dirty = desk.document.delete_text_matches(&[target], &desk.library).unwrap();
    assert_eq!(dirty, vec![desk.pages[0]]);
    assert_eq!(desk.lines(0), vec!["Page One Body"]);
    assert!(desk.lines(1).iter().any(|text| text.contains("Shared Footer")));

    desk.document.undo();
    assert!(desk.lines(0).iter().any(|text| text.contains("Shared Footer")));
}

#[test]
fn bulk_rename_substring_pattern_restyle_and_move_work_in_one_undo() {
    let bytes = multi_page_pdf(&[
        "BT /F1 10 Tf 40 30 Td (info@old.com) Tj 420 0 Td (Page 1 of 3) Tj ET",
        "BT /F1 10 Tf 40 30 Td (info@old.com) Tj 420 0 Td (Page 2 of 3) Tj ET",
        "BT /F1 10 Tf 40 30 Td (info@old.com) Tj 420 0 Td (Page 3 of 3) Tj ET",
    ]);
    let mut desk = Desk::open(bytes);

    // 1) Full rename across all 3 pages
    let email_matches = desk
        .document
        .matching_text(desk.pages[0], desk.line_index(0, "info@old.com"), TextMatchMode::Exact, TextMatchOptions::default(), &desk.library)
        .unwrap();
    assert_eq!(email_matches.len(), 3);
    let edit = BulkTextEdit {
        targets: email_matches.iter().map(|m| BulkTextTarget { page: m.page, lines: m.lines.clone(), replacement_text: None }).collect(),
        replace: Some((TextReplaceMode::Full { to: "hello@new.com".to_string() }, TextAnchor::Left)),
        style: None,
        offset: None,
        width: None,
    };
    let dirty = desk.document.edit_text_matches(&edit, &desk.library).unwrap();
    assert_eq!(dirty.len(), 3);
    assert!(desk.lines(0).iter().any(|t| t == "hello@new.com"));
    assert!(desk.lines(1).iter().any(|t| t == "hello@new.com"));
    assert!(desk.lines(2).iter().any(|t| t == "hello@new.com"));
    desk.document.undo();
    assert!(desk.lines(0).iter().any(|t| t == "info@old.com"));

    // 2) Pattern template rewrite preserving each page's own page numbers
    let page_matches = desk
        .document
        .matching_text(desk.pages[0], desk.line_index(0, "Page 1 of 3"), TextMatchMode::Pattern, TextMatchOptions::default(), &desk.library)
        .unwrap();
    assert_eq!(page_matches.len(), 3);
    let pattern_edit = BulkTextEdit {
        targets: page_matches.iter().map(|m| BulkTextTarget { page: m.page, lines: m.lines.clone(), replacement_text: None }).collect(),
        replace: Some((TextReplaceMode::Pattern { template: "# / #".to_string() }, TextAnchor::Right)),
        style: Some(TextStyle { color: Some([0.8, 0.1, 0.1]), ..Default::default() }),
        offset: Some((0.0, -5.0)),
        width: None,
    };
    let dirty = desk.document.edit_text_matches(&pattern_edit, &desk.library).unwrap();
    assert_eq!(dirty.len(), 3);
    assert!(desk.lines(0).iter().any(|t| t == "1 / 3"));
    assert!(desk.lines(1).iter().any(|t| t == "2 / 3"));
    assert!(desk.lines(2).iter().any(|t| t == "3 / 3"));

    // Single undo reverts text, color, AND move across all 3 pages!
    desk.document.undo();
    assert!(desk.lines(0).iter().any(|t| t == "Page 1 of 3"));
    assert!(desk.lines(2).iter().any(|t| t == "Page 3 of 3"));
}

#[test]
fn bulk_edit_of_shared_form_footer_on_one_page_leaves_other_page_untouched() {
    let mut desk = Desk::open(shared_form_footer_pdf());
    let line = desk.line_index(0, "Shared Footer");
    let matches = desk
        .document
        .matching_text(desk.pages[0], line, TextMatchMode::Exact, TextMatchOptions::default(), &desk.library)
        .unwrap();
    assert_eq!(matches.len(), 2);

    let edit = BulkTextEdit {
        targets: vec![BulkTextTarget { page: matches[0].page, lines: matches[0].lines.clone(), replacement_text: None }],
        replace: Some((TextReplaceMode::Substring { find: "Shared".into(), to: "Custom".into(), case_sensitive: false }, TextAnchor::Left)),
        style: None,
        offset: None,
        width: None,
    };
    let dirty = desk.document.edit_text_matches(&edit, &desk.library).unwrap();
    assert_eq!(dirty, vec![desk.pages[0]]);
    assert!(desk.lines(0).iter().any(|t| t == "Custom Footer"));
    assert!(desk.lines(1).iter().any(|t| t == "Shared Footer"));
}

#[test]
fn text_match_preserves_raw_text_and_style_and_skips_noop_bulk_edits() {
    let long_a = "This is a deliberately long first line that exceeds eighty characters so preview truncation happens.";
    let long_b = "Second line continues cleanly underneath.";
    let stream = format!(
        "0.2 0.4 0.8 rg BT /F1 14 Tf 40 700 Td ({long_a}) Tj 0 -18 Td ({long_b}) Tj ET"
    );
    let mut desk = Desk::open(multi_page_pdf(&[&stream, &stream]));
    let line = desk.line_index(0, "deliberately long");
    let matches = desk
        .document
        .matching_text(desk.pages[0], line, TextMatchMode::Exact, TextMatchOptions::default(), &desk.library)
        .unwrap();
    assert_eq!(matches.len(), 2);
    assert!(matches[0].text.ends_with('…'), "preview text should stay truncated: {}", matches[0].text);
    assert!(!matches[0].raw_text.ends_with('…'), "raw_text must not be truncated");
    assert!(
        matches[0].raw_text.contains(long_a) && matches[0].raw_text.contains(long_b),
        "raw_text should contain full lines: {:?}",
        matches[0].raw_text
    );
    let style = matches[0].style.as_ref().expect("style should be populated");
    assert!((style.size - 14.0).abs() < 0.01, "unexpected size {}", style.size);
    let color = style.color.expect("fill color should be captured");
    assert!((color[0] - 0.2).abs() < 0.01 && (color[1] - 0.4).abs() < 0.01 && (color[2] - 0.8).abs() < 0.01);

    let noop = BulkTextEdit {
        targets: matches
            .iter()
            .map(|m| BulkTextTarget {
                page: m.page,
                lines: m.lines.clone(),
                replacement_text: Some(m.raw_text.clone()),
            })
            .collect(),
        replace: Some((TextReplaceMode::ExactPerTarget, TextAnchor::Auto)),
        style: None,
        offset: None,
        width: None,
    };
    let dirty = desk.document.edit_text_matches(&noop, &desk.library).unwrap();
    assert!(dirty.is_empty(), "no-op edit using raw_text should not rewrite matched paragraphs");
}

#[test]
fn bulk_editing_two_paragraphs_on_same_page_preserves_both_fallback_fonts() {
    let mut desk = Desk::open(multi_page_pdf(&[
        "BT /F1 12 Tf 40 700 Td (Alpha One) Tj 0 -200 Td (Beta Two) Tj ET",
    ]));
    let alpha = desk.line_index(0, "Alpha One");
    let beta = desk.line_index(0, "Beta Two");
    let edit = BulkTextEdit {
        targets: vec![
            BulkTextTarget { page: desk.pages[0], lines: vec![alpha], replacement_text: Some("Alpha Bold".into()) },
            BulkTextTarget { page: desk.pages[0], lines: vec![beta], replacement_text: Some("Beta Bold".into()) },
        ],
        replace: Some((TextReplaceMode::ExactPerTarget, TextAnchor::Left)),
        style: Some(TextStyle { bold: Some(true), ..Default::default() }),
        offset: None,
        width: None,
    };
    let dirty = desk.document.edit_text_matches(&edit, &desk.library).unwrap();
    assert_eq!(dirty, vec![desk.pages[0]]);
    let lines = desk.lines(0);
    assert_eq!(lines, vec!["Alpha Bold", "Beta Bold"]);
    for (i, text) in lines.iter().enumerate() {
        let info = desk.document.paragraph_info(desk.pages[0], i, &desk.library).unwrap();
        let style = info.style.expect("paragraph_info should include style");
        assert!(style.bold, "expected bold style preserved on {text:?}");
    }
}

#[test]
fn default_anchor_keeps_edited_text_left_edge_pinned_on_right_side_of_page() {
    let bytes = multi_page_pdf(&["BT /F1 12 Tf 460 700 Td (OM700R) Tj ET"]);
    let mut left_desk = Desk::open(bytes.clone());
    let before_left = left_desk.document.view(&left_desk.library).text_layout(left_desk.pages[0]).unwrap().lines()[0].left();
    let default_edit = BulkTextEdit {
        targets: vec![BulkTextTarget { page: left_desk.pages[0], lines: vec![0], replacement_text: Some("OM7".into()) }],
        replace: Some((TextReplaceMode::ExactPerTarget, TextAnchor::default())),
        style: None,
        offset: None,
        width: None,
    };
    left_desk.document.edit_text_matches(&default_edit, &left_desk.library).unwrap();
    let after_default = left_desk.document.view(&left_desk.library).text_layout(left_desk.pages[0]).unwrap().lines()[0].left();
    assert!(
        (after_default - before_left).abs() < 0.01,
        "default anchor should keep left edge pinned: before={before_left}, after={after_default}"
    );

    let mut auto_desk = Desk::open(bytes);
    let before_right = auto_desk.document.view(&auto_desk.library).text_layout(auto_desk.pages[0]).unwrap().lines()[0].right();
    let auto_edit = BulkTextEdit {
        targets: vec![BulkTextTarget { page: auto_desk.pages[0], lines: vec![0], replacement_text: Some("OM7".into()) }],
        replace: Some((TextReplaceMode::ExactPerTarget, TextAnchor::Auto)),
        style: None,
        offset: None,
        width: None,
    };
    auto_desk.document.edit_text_matches(&auto_edit, &auto_desk.library).unwrap();
    let after_right = auto_desk.document.view(&auto_desk.library).text_layout(auto_desk.pages[0]).unwrap().lines()[0].right();
    assert!(
        (after_right - before_right).abs() < 0.5,
        "explicit Auto anchor should still keep right edge pinned: before={before_right}, after={after_right}"
    );
}

#[test]
fn page_paragraphs_returns_all_including_overlapping_paragraphs() {
    let bytes = multi_page_pdf(&[
        "BT /F1 12 Tf 40 700 Td (Front Title) Tj ET BT /F1 12 Tf 40 700 Td (Underlying Label) Tj ET BT /F1 12 Tf 200 700 Td (Side Cell) Tj ET",
    ]);
    let desk = Desk::open(bytes);
    let paragraphs = desk.document.page_paragraphs(desk.pages[0], &desk.library).unwrap();
    let texts: Vec<&str> = paragraphs.iter().map(|p| p.text.as_str()).collect();
    assert!(texts.iter().any(|t| t.contains("Front Title")), "missing Front Title in {texts:?}");
    assert!(texts.iter().any(|t| t.contains("Underlying Label")), "missing Underlying Label in {texts:?}");
    assert!(texts.iter().any(|t| t.contains("Side Cell")), "missing Side Cell in {texts:?}");
}
