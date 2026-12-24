use crate::support;

use support::rendering::library;
use support::synthetic_pdf::{Row, SyntheticPdf};
use tintenfisch::document::Document;
use tintenfisch::geometry::Matrix;
use tintenfisch::page_vectors::{DisplaySegment, VectorOrder, VectorShapeKind, VectorStylePatch};
use tintenfisch::pages::PageId;

struct Desk {
    document: Document,
    pages: Vec<PageId>,
}

impl Desk {
    fn open(bytes: Vec<u8>) -> Self {
        let library = library();
        let document = Document::open(bytes, "").unwrap();
        let pages = document.view(&library).pages().unwrap().iter().map(|page| page.id).collect();
        Self { document, pages }
    }
}

fn multi_page_pdf(contents: &[&str]) -> Vec<u8> {
    let mut pdf = SyntheticPdf::new("1.4");
    pdf.object(1, 0, "<< /Type /Catalog /Pages 2 0 R >>");
    let kids: Vec<String> = (0..contents.len()).map(|i| format!("{} 0 R", 3 + i * 2)).collect();
    pdf.object(2, 0, &format!("<< /Type /Pages /Kids [{}] /Count {} >>", kids.join(" "), contents.len()));
    let mut rows = vec![(0, Row::Free(65535)), (1, Row::InUse(1)), (2, Row::InUse(2))];
    for (i, body) in contents.iter().enumerate() {
        let page_id = 3 + i as u32 * 2;
        let content_id = page_id + 1;
        pdf.object(
            page_id,
            0,
            &format!(
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 400] /Resources << >> /Contents {content_id} 0 R >>"
            ),
        );
        pdf.stream(content_id, "", body.as_bytes());
        rows.push((page_id, Row::InUse(page_id)));
        rows.push((content_id, Row::InUse(content_id)));
    }
    let size = 3 + contents.len() as u32 * 2;
    let start = pdf.xref_table(&rows, &format!("<< /Size {size} /Root 1 0 R >>"));
    pdf.startxref(start).finish()
}

fn shared_form_icon_pdf() -> Vec<u8> {
    let mut pdf = SyntheticPdf::new("1.4");
    pdf.object(1, 0, "<< /Type /Catalog /Pages 2 0 R >>");
    pdf.object(2, 0, "<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>");
    let icon = b"q 1 0 0 rg 0 0 20 20 re f 0 0 1 RG 2 w 0 0 m 20 20 l S Q";
    pdf.stream(7, "/Type /XObject /Subtype /Form /BBox [0 0 20 20]", icon);
    for (page_id, content_id, body) in [
        (3u32, 4u32, "q 1 0 0 1 50 300 cm /Ic1 Do Q"),
        (5u32, 6u32, "q 1 0 0 1 100 300 cm /Ic1 Do Q"),
    ] {
        pdf.object(
            page_id,
            0,
            &format!(
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 400] /Resources << /XObject << /Ic1 7 0 R >> >> /Contents {content_id} 0 R >>"
            ),
        );
        pdf.stream(content_id, "", body.as_bytes());
    }
    let mut rows = vec![(0, Row::Free(65535))];
    for id in 1..=7 {
        rows.push((id, Row::InUse(id)));
    }
    let start = pdf.xref_table(&rows, "<< /Size 8 /Root 1 0 R >>");
    pdf.startxref(start).finish()
}

#[test]
fn lists_groups_and_moves_and_restyles_shapes_with_single_undo() {
    let bytes = multi_page_pdf(&[
        // Two overlapping shapes forming group 1, plus one far-away line forming group 2
        "q 1 0 0 rg 20 300 40 40 re f 0 0 0 RG 2 w 30 310 m 70 350 l S 0 1 0 RG 1 w 250 100 m 350 100 l S Q",
    ]);
    let mut desk = Desk::open(bytes);
    let page = desk.pages[0];
    let vectors = desk.document.vectors(page).unwrap();
    assert_eq!(vectors.len(), 3);
    assert_eq!(vectors[0].shape_kind, VectorShapeKind::Rect);
    assert_eq!(vectors[1].shape_kind, VectorShapeKind::Line);
    assert_eq!(vectors[2].shape_kind, VectorShapeKind::Line);
    assert_eq!(vectors[0].group_id, vectors[1].group_id, "overlapping shapes share a group");
    assert_ne!(vectors[0].group_id, vectors[2].group_id, "far line is its own group");

    let old_x = vectors[0].frame.x;
    desk.document.transform_vectors(page, &[0, 1], Matrix::translate(25.0, 10.0)).unwrap();
    let moved = desk.document.vectors(page).unwrap();
    assert!((moved[0].frame.x - (old_x + 25.0)).abs() < 1e-2);
    assert!((moved[2].frame.x - vectors[2].frame.x).abs() < 1e-2, "unselected line stays put");

    // Restyle line width and stroke color without leaking into other shapes
    desk.document
        .restyle_vectors(
            page,
            &[2],
            &VectorStylePatch { stroke_color: Some(Some([0.9, 0.2, 0.1])), line_width: Some(4.0), dash: Some(vec![6.0, 3.0]), ..Default::default() },
        )
        .unwrap();
    let restyled = desk.document.vectors(page).unwrap();
    assert!((restyled[2].stroke_width_display - 4.0).abs() < 1e-2);
    assert_eq!(restyled[2].style.dash, vec![6.0, 3.0]);

    // Reshape endpoint directly on the straight line
    let segments = vec![DisplaySegment::MoveTo { x: 200.0, y: 150.0 }, DisplaySegment::LineTo { x: 380.0, y: 200.0 }];
    desk.document.reshape_vector(page, 2, &segments).unwrap();
    let reshaped = desk.document.vectors(page).unwrap();
    assert!((reshaped[2].frame.width - 180.0).abs() < 6.0);

    // Undo restores step by step
    desk.document.undo();
    desk.document.undo();
    desk.document.undo();
    let undone = desk.document.vectors(page).unwrap();
    assert!((undone[0].frame.x - old_x).abs() < 1e-2);
}

#[test]
fn matches_and_deletes_shared_form_vector_icon_cleanly_across_pages() {
    let mut desk = Desk::open(shared_form_icon_pdf());
    let first_page_vectors = desk.document.vectors(desk.pages[0]).unwrap();
    assert_eq!(first_page_vectors.len(), 2);
    assert!(first_page_vectors[0].is_form_group);
    assert_eq!(first_page_vectors[0].group_id, first_page_vectors[1].group_id);

    let matches = desk.document.matching_vectors(desk.pages[0], 0).unwrap();
    assert_eq!(matches.len(), 2);

    // Delete only on page 0 -> page 1 keeps its icon untouched
    let dirty = desk.document.delete_vectors(&[(desk.pages[0], vec![0, 1])]).unwrap();
    assert_eq!(dirty, vec![desk.pages[0]]);
    assert!(desk.document.vectors(desk.pages[0]).unwrap().is_empty());
    assert_eq!(desk.document.vectors(desk.pages[1]).unwrap().len(), 2);

    desk.document.undo();
    assert_eq!(desk.document.vectors(desk.pages[0]).unwrap().len(), 2);
}

#[test]
fn exports_inserts_replaces_and_reorders_svg_vectors() {
    let bytes = multi_page_pdf(&["q 0 0 1 RG 2 w 10 350 m 110 350 l S 1 0 0 rg 50 250 40 40 re f Q"]);
    let mut desk = Desk::open(bytes);
    let page = desk.pages[0];

    let exported = desk.document.export_vectors_svg(page, &[0, 1]).unwrap();
    assert!(exported.contains("<svg") && exported.contains("<path"));

    let svg = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
        <rect x="10" y="10" width="80" height="40" fill="#ff0000" stroke="#000000" stroke-width="2"/>
        <circle cx="50" cy="70" r="15" fill="#00ff00"/>
        <line x1="0" y1="90" x2="100" y2="90" stroke="#0000ff" stroke-width="3"/>
    </svg>"##;
    desk.document.insert_svg(page, svg, (200.0, 200.0)).unwrap();
    let after_insert = desk.document.vectors(page).unwrap();
    assert_eq!(after_insert.len(), 5);

    desk.document.reorder_vectors(page, &[0], VectorOrder::Back).unwrap();
    assert_eq!(desk.document.vectors(page).unwrap().len(), 5);

    desk.document.replace_vectors_with_svg(page, &[0], r##"<svg viewBox="0 0 20 20"><rect x="0" y="0" width="20" height="20" fill="#123456"/></svg>"##).unwrap();
    assert_eq!(desk.document.vectors(page).unwrap().len(), 5);
}
