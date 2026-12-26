use crate::support;

use support::rendering::library;
use support::synthetic_pdf::{Row, SyntheticPdf};
use tintenfisch::document::{Document, ImageMatch, MixedObjectSelection, ObjectMatchOptions};
use tintenfisch::edit::{TextMatchMode, TextMatchTarget};
use tintenfisch::fonts::FontLibrary;
use tintenfisch::page_vectors::{VectorMatchScope, VectorMatchStrictness};
use tintenfisch::pages::PageId;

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

    fn line_texts(&self, page: usize) -> Vec<String> {
        self.document
            .view(&self.library)
            .text_layout(self.pages[page])
            .unwrap()
            .lines()
            .iter()
            .map(|line| line.clusters.iter().map(|c| c.text.as_str()).collect())
            .collect()
    }
}

fn shared_footer_mixed_pdf() -> Vec<u8> {
    let mut pdf = SyntheticPdf::new("1.4");
    pdf.object(1, 0, "<< /Type /Catalog /Pages 2 0 R >>");
    pdf.object(2, 0, "<< /Type /Pages /Kids [4 0 R 6 0 R] /Count 2 >>");
    pdf.object(3, 0, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
    // 1x1 RGB image XObject
    pdf.stream(9, "/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8", b"\xff\x00\x00");
    // Shared Form XObject with: horizontal rule + logo image + footer text
    let form_body = b"q 1 w 40 50 m 560 50 l S Q q 20 0 0 20 40 20 cm /Im1 Do Q BT /F1 9 Tf 70 26 Td (Footer Co) Tj ET";
    pdf.stream(
        8,
        "/Type /XObject /Subtype /Form /BBox [0 0 600 80] /Resources << /Font << /F1 3 0 R >> /XObject << /Im1 9 0 R >> >>",
        form_body,
    );
    for (page_id, content_id, body) in [
        (4u32, 5u32, "BT /F1 12 Tf 40 700 Td (Body One) Tj ET /Fm1 Do"),
        (6u32, 7u32, "BT /F1 12 Tf 40 700 Td (Body Two) Tj ET /Fm1 Do"),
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
    for id in 1..=9 {
        rows.push((id, Row::InUse(id)));
    }
    let start = pdf.xref_table(&rows, "<< /Size 10 /Root 1 0 R >>");
    pdf.startxref(start).finish()
}

fn page_template_mixed_pdf() -> Vec<u8> {
    let mut pdf = SyntheticPdf::new("1.4");
    pdf.object(1, 0, "<< /Type /Catalog /Pages 2 0 R >>");
    pdf.object(2, 0, "<< /Type /Pages /Kids [4 0 R 6 0 R] /Count 2 >>");
    pdf.object(3, 0, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
    pdf.stream(8, "/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8", b"\x00\x00\xff");
    let page1 = "q 1 w 40 50 m 560 50 l S Q q 20 0 0 20 40 20 cm /Im1 Do Q q 20 0 0 20 300 400 cm /Im1 Do Q BT /F1 9 Tf 70 26 Td (Page 1 of 2) Tj ET";
    let page2 = "q 1 w 40 50 m 560 50 l S Q q 20 0 0 20 40 20 cm /Im1 Do Q BT /F1 9 Tf 70 26 Td (Page 2 of 2) Tj ET";
    for (page_id, content_id, body) in [(4u32, 5u32, page1), (6u32, 7u32, page2)] {
        pdf.object(
            page_id,
            0,
            &format!(
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 3 0 R >> /XObject << /Im1 8 0 R >> >> /Contents {content_id} 0 R >>"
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
fn multi_image_match_by_position_move_and_delete_in_one_undo() {
    let mut desk = Desk::open(page_template_mixed_pdf());
    let same_pos = desk
        .document
        .matching_images_with_options(desk.pages[0], 0, VectorMatchScope::SamePosition, 4.0, None)
        .unwrap();
    assert_eq!(same_pos.len(), 2, "only the bottom-left image matches at the same position");

    let anywhere = desk
        .document
        .matching_images_with_options(desk.pages[0], 0, VectorMatchScope::Anywhere, 4.0, None)
        .unwrap();
    assert_eq!(anywhere.len(), 3, "all three placements match anywhere");

    let before0 = desk.document.images(desk.pages[0]).unwrap()[0];
    let before1 = desk.document.images(desk.pages[1]).unwrap()[0];
    let dirty = desk.document.move_images_many(&same_pos, 10.0, -5.0).unwrap();
    assert_eq!(dirty.len(), 2);
    let after0 = desk.document.images(desk.pages[0]).unwrap()[0];
    let after1 = desk.document.images(desk.pages[1]).unwrap()[0];
    assert!((after0.x - (before0.x + 10.0)).abs() < 0.01 && (after0.y - (before0.y - 5.0)).abs() < 0.01);
    assert!((after1.x - (before1.x + 10.0)).abs() < 0.01 && (after1.y - (before1.y - 5.0)).abs() < 0.01);

    desk.document.undo();
    assert!((desk.document.images(desk.pages[0]).unwrap()[0].x - before0.x).abs() < 0.01);

    let deleted_dirty = desk.document.delete_images_many(&same_pos).unwrap();
    assert_eq!(deleted_dirty.len(), 2);
    assert_eq!(desk.document.images(desk.pages[0]).unwrap().len(), 1);
    assert_eq!(desk.document.images(desk.pages[1]).unwrap().len(), 0);
    desk.document.undo();
    assert_eq!(desk.document.images(desk.pages[0]).unwrap().len(), 2);
    assert_eq!(desk.document.images(desk.pages[1]).unwrap().len(), 1);
}

#[test]
fn mixed_selection_move_and_delete_on_shared_form_copy_once_and_undo_atomically() {
    let mut desk = Desk::open(shared_footer_mixed_pdf());
    let footer_line = desk
        .line_texts(0)
        .iter()
        .position(|t| t.contains("Footer Co"))
        .expect("footer line exists");
    let before_img_p0 = desk.document.images(desk.pages[0]).unwrap()[0];
    let before_img_p1 = desk.document.images(desk.pages[1]).unwrap()[0];
    let before_vec_p0 = desk.document.vectors(desk.pages[0]).unwrap()[0].frame;
    let before_vec_p1 = desk.document.vectors(desk.pages[1]).unwrap()[0].frame;

    let selection = MixedObjectSelection {
        images: vec![ImageMatch { page: desk.pages[0], index: 0 }],
        text: vec![TextMatchTarget {
            page: desk.pages[0],
            lines: vec![footer_line],
            include_rules: false,
            include_images: false,
            band_height: None,
        }],
        vectors: vec![(desk.pages[0], vec![0])],
    };

    // Move image + text + vector on page 1 ONLY -> page 2 stays untouched, single undo reverts all 3.
    let dirty = desk.document.move_objects(&selection, 12.0, -6.0, &desk.library).unwrap();
    assert_eq!(dirty, vec![desk.pages[0]]);
    let after_img_p0 = desk.document.images(desk.pages[0]).unwrap()[0];
    let after_img_p1 = desk.document.images(desk.pages[1]).unwrap()[0];
    let after_vec_p0 = desk.document.vectors(desk.pages[0]).unwrap()[0].frame;
    let after_vec_p1 = desk.document.vectors(desk.pages[1]).unwrap()[0].frame;
    assert!((after_img_p0.x - (before_img_p0.x + 12.0)).abs() < 0.01);
    assert!((after_img_p1.x - before_img_p1.x).abs() < 0.01, "page 2 image must stay untouched");
    assert!((after_vec_p0.x - (before_vec_p0.x + 12.0)).abs() < 0.01);
    assert!((after_vec_p1.x - before_vec_p1.x).abs() < 0.01, "page 2 vector must stay untouched");

    desk.document.undo();
    assert!((desk.document.images(desk.pages[0]).unwrap()[0].x - before_img_p0.x).abs() < 0.01);
    assert!((desk.document.vectors(desk.pages[0]).unwrap()[0].frame.x - before_vec_p0.x).abs() < 0.01);

    // Delete image + text + vector on page 1 ONLY -> page 2 keeps all 3, single undo restores all 3.
    let del_dirty = desk.document.delete_objects(&selection, &desk.library).unwrap();
    assert_eq!(del_dirty, vec![desk.pages[0]]);
    assert!(desk.document.images(desk.pages[0]).unwrap().is_empty());
    assert!(desk.document.vectors(desk.pages[0]).unwrap().is_empty());
    assert_eq!(desk.line_texts(0), vec!["Body One"]);
    assert_eq!(desk.document.images(desk.pages[1]).unwrap().len(), 1);
    assert_eq!(desk.document.vectors(desk.pages[1]).unwrap().len(), 1);
    assert!(desk.line_texts(1).iter().any(|t| t.contains("Footer Co")));

    desk.document.undo();
    assert_eq!(desk.document.images(desk.pages[0]).unwrap().len(), 1);
    assert_eq!(desk.document.vectors(desk.pages[0]).unwrap().len(), 1);
    assert!(desk.line_texts(0).iter().any(|t| t.contains("Footer Co")));
}

#[test]
fn mixed_template_matching_finds_complete_pattern_groups_across_pages() {
    let desk = Desk::open(page_template_mixed_pdf());
    let footer_line = desk
        .line_texts(0)
        .iter()
        .position(|t| t.contains("Page 1 of 2"))
        .expect("page 1 footer line exists");
    let template = MixedObjectSelection {
        images: vec![ImageMatch { page: desk.pages[0], index: 0 }],
        text: vec![TextMatchTarget {
            page: desk.pages[0],
            lines: vec![footer_line],
            include_rules: false,
            include_images: false,
            band_height: None,
        }],
        vectors: vec![(desk.pages[0], vec![0])],
    };
    let options = ObjectMatchOptions {
        scope: VectorMatchScope::SamePosition,
        position_tolerance: 4.0,
        vector_strictness: VectorMatchStrictness::Exact,
        text_mode: TextMatchMode::Pattern,
        page_ids: None,
    };
    let groups = desk.document.matching_object_groups(desk.pages[0], &template, &options, &desk.library).unwrap();
    assert_eq!(groups.len(), 2);
    assert_eq!(groups[0].page, desk.pages[0]);
    assert_eq!(groups[1].page, desk.pages[1]);
    for group in &groups {
        assert_eq!(group.images.len(), 1);
        assert_eq!(group.text_lines.len(), 1);
        assert_eq!(group.vectors.len(), 1);
    }
}
