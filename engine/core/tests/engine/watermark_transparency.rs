use crate::support::rendering::library;
use crate::support::synthetic_pdf::{Row, SyntheticPdf};
use tintenfisch::document::Document;

fn build_pdf(setup: impl FnOnce(&mut SyntheticPdf) -> Vec<(u32, Row)>) -> Document {
    let mut pdf = SyntheticPdf::new("1.5");
    let rows = setup(&mut pdf);
    let size = rows.len();
    let start = pdf.xref_table(&rows, &format!("<< /Size {size} /Root 1 0 R >>"));
    Document::open(pdf.startxref(start).finish(), "").unwrap()
}

fn pixel(raster: &tintenfisch::render::Raster, x: u32, y: u32) -> [u8; 3] {
    let p = raster.pixel(x, y);
    [p[0], p[1], p[2]]
}

#[test]
fn ext_gstate_resolves_indirect_alpha_and_blend_mode() {
    let doc = build_pdf(|pdf| {
        pdf.object(1, 0, "<< /Type /Catalog /Pages 2 0 R >>")
            .object(2, 0, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>")
            .object(
                3,
                0,
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R \
                 /Resources << /ExtGState << /GS1 5 0 R >> >> >>",
            )
            .stream(4, "", b"q /GS1 gs 1 0 0 rg 0 0 100 100 re f Q")
            .object(5, 0, "<< /Type /ExtGState /ca 6 0 R /CA 6 0 R /BM 7 0 R >>")
            .object(6, 0, "0.2")
            .object(7, 0, "/Multiply");
        vec![
            (0, Row::Free(65535)),
            (1, Row::InUse(1)),
            (2, Row::InUse(2)),
            (3, Row::InUse(3)),
            (4, Row::InUse(4)),
            (5, Row::InUse(5)),
            (6, Row::InUse(6)),
            (7, Row::InUse(7)),
        ]
    });
    let lib = library();
    let page = doc.view(&lib).pages().unwrap()[0].id;
    let raster = doc.view(&lib).render(page, 1.0, None).unwrap();
    // Red at 0.2 opacity over white => ~(255, 204, 204).
    let [r, g, b] = pixel(&raster, 50, 50);
    assert!(r > 245 && (195..=215).contains(&g) && (195..=215).contains(&b), "got rgb=({r},{g},{b})");
}

#[test]
fn ext_gstate_smask_masks_drawing_with_alpha_and_luminosity() {
    let doc = build_pdf(|pdf| {
        pdf.object(1, 0, "<< /Type /Catalog /Pages 2 0 R >>")
            .object(2, 0, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>")
            .object(
                3,
                0,
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R \
                 /Resources << /ExtGState << /AlphaMask 5 0 R /LumMask 7 0 R >> >> >>",
            )
            // Left half uses alpha SMask (group draws red at ca=0.2 on left 50pt only); right half uses luminosity SMask (0.25 gray).
            .stream(
                4,
                "",
                b"q /AlphaMask gs 0 0 1 rg 0 0 50 100 re f Q \
                  q /LumMask gs 0 0 1 rg 50 0 50 100 re f Q",
            )
            .object(5, 0, "<< /Type /ExtGState /SMask << /Type /Mask /S /Alpha /G 6 0 R >> >>")
            .stream(
                6,
                "/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Group << /S /Transparency /I true >> \
                 /Resources << /ExtGState << /Low << /ca 0.2 >> >> >>",
                b"/Low gs 0 0 0 rg 0 0 50 100 re f",
            )
            .object(7, 0, "<< /Type /ExtGState /SMask << /Type /Mask /S /Luminosity /G 8 0 R >> >>")
            .stream(
                8,
                "/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Group << /S /Transparency /I true >>",
                b"0.25 g 50 0 50 100 re f",
            );
        vec![
            (0, Row::Free(65535)),
            (1, Row::InUse(1)),
            (2, Row::InUse(2)),
            (3, Row::InUse(3)),
            (4, Row::InUse(4)),
            (5, Row::InUse(5)),
            (6, Row::InUse(6)),
            (7, Row::InUse(7)),
            (8, Row::InUse(8)),
        ]
    });
    let lib = library();
    let page = doc.view(&lib).pages().unwrap()[0].id;
    let raster = doc.view(&lib).render(page, 1.0, None).unwrap();
    // Blue at 0.2 alpha over white => ~(204, 204, 255).
    let left = pixel(&raster, 25, 50);
    assert!(left[0] > 190 && left[1] > 190 && left[2] > 245, "alpha smask left={left:?}");
    // Blue at 0.25 luminosity over white => ~(191, 191, 255).
    let right = pixel(&raster, 75, 50);
    assert!(right[0] > 180 && right[0] < 210 && right[2] > 245, "lum smask right={right:?}");
}

#[test]
fn transparency_group_preserves_outer_opacity_when_inner_resets_ca() {
    let doc = build_pdf(|pdf| {
        pdf.object(1, 0, "<< /Type /Catalog /Pages 2 0 R >>")
            .object(2, 0, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>")
            .object(
                3,
                0,
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R \
                 /Resources << /ExtGState << /Fade << /ca 0.2 /CA 0.2 >> >> /XObject << /Wm 5 0 R >> >> >>",
            )
            .stream(4, "", b"q /Fade gs /Wm Do Q")
            // Form XObject is a transparency group whose inner stream explicitly resets ca=1.0
            // and draws two overlapping black rectangles.
            .stream(
                5,
                "/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Group << /S /Transparency /I true >> \
                 /Resources << /ExtGState << /Opaque << /ca 1.0 >> >> >>",
                b"/Opaque gs 0 0 0 rg 10 10 80 80 re f 20 20 60 60 re f",
            );
        vec![
            (0, Row::Free(65535)),
            (1, Row::InUse(1)),
            (2, Row::InUse(2)),
            (3, Row::InUse(3)),
            (4, Row::InUse(4)),
            (5, Row::InUse(5)),
        ]
    });
    let lib = library();
    let page = doc.view(&lib).pages().unwrap()[0].id;
    let raster = doc.view(&lib).render(page, 1.0, None).unwrap();
    // Black at 0.2 group opacity over white => ~(204, 204, 204), identical in single and overlap regions.
    let single = pixel(&raster, 15, 15);
    let overlap = pixel(&raster, 50, 50);
    assert!((195..=215).contains(&single[0]), "single={single:?}");
    assert_eq!(single, overlap, "overlapping shapes in a transparency group must composite uniformly");
}

#[test]
fn watermark_annotation_renders_behind_content_and_honors_ca_opacity() {
    let doc = build_pdf(|pdf| {
        pdf.object(1, 0, "<< /Type /Catalog /Pages 2 0 R >>")
            .object(2, 0, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>")
            .object(
                3,
                0,
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R /Annots [5 0 R] >>",
            )
            // Page content draws an opaque green square in the center.
            .stream(4, "", b"0 1 0 rg 30 30 40 40 re f")
            // Watermark annotation covers the whole page in red at /CA 0.2.
            .object(
                5,
                0,
                "<< /Type /Annot /Subtype /Watermark /Rect [0 0 100 100] /CA 0.2 /AP << /N 6 0 R >> >>",
            )
            .stream(6, "/Type /XObject /Subtype /Form /BBox [0 0 100 100]", b"1 0 0 rg 0 0 100 100 re f");
        vec![
            (0, Row::Free(65535)),
            (1, Row::InUse(1)),
            (2, Row::InUse(2)),
            (3, Row::InUse(3)),
            (4, Row::InUse(4)),
            (5, Row::InUse(5)),
            (6, Row::InUse(6)),
        ]
    });
    let lib = library();
    let page = doc.view(&lib).pages().unwrap()[0].id;
    let raster = doc.view(&lib).render(page, 1.0, None).unwrap();
    // Outside green square: red at 0.2 over white => ~(255, 204, 204).
    let wm_only = pixel(&raster, 10, 10);
    assert!(wm_only[0] > 245 && (195..=215).contains(&wm_only[1]), "watermark={wm_only:?}");
    // Inside green square: opaque green MUST remain on top of watermark.
    let center = pixel(&raster, 50, 50);
    assert!(center[0] < 10 && center[1] > 245 && center[2] < 10, "content must sit in front of watermark, got {center:?}");
}

#[test]
fn render_focused_brings_background_watermark_image_forward_without_mutating_pdf() {
    let doc = build_pdf(|pdf| {
        pdf.object(1, 0, "<< /Type /Catalog /Pages 2 0 R >>")
            .object(2, 0, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>")
            .object(
                3,
                0,
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R \
                 /Resources << /ExtGState << /Fade << /ca 0.15 >> >> /XObject << /Wm 5 0 R >> >> >>",
            )
            // Red watermark behind at 0.15 opacity, opaque blue foreground square in the center.
            .stream(
                4,
                "",
                b"q /Fade gs 100 0 0 100 0 0 cm /Wm Do Q \
                  q 0 0 1 rg 25 25 50 50 re f Q",
            )
            .stream(
                5,
                "/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8",
                b"\xff\x00\x00",
            );
        vec![
            (0, Row::Free(65535)),
            (1, Row::InUse(1)),
            (2, Row::InUse(2)),
            (3, Row::InUse(3)),
            (4, Row::InUse(4)),
            (5, Row::InUse(5)),
        ]
    });
    let lib = library();
    let page = doc.view(&lib).pages().unwrap()[0].id;

    // Normal view: watermark is behind and faded (~0.15 red over white), blue center is on top.
    let normal = doc.view(&lib).render_focused(page, 1.0, None, None).unwrap();
    let bg = pixel(&normal, 10, 10);
    assert!(bg[0] > 245 && (205..=225).contains(&bg[1]), "normal bg={bg:?}");
    let fg = pixel(&normal, 50, 50);
    assert!(fg[0] < 10 && fg[2] > 245, "normal center must stay blue, got {fg:?}");

    // Focused view (double-clicked): watermark image is brought forward clearly in front.
    let focused = doc.view(&lib).render_focused(page, 1.0, None, Some(0)).unwrap();
    let focused_center = pixel(&focused, 50, 50);
    assert!(focused_center[0] > 245 && focused_center[2] < 10, "focused center must show red watermark, got {focused_center:?}");

    // Deselected again (and saved PDF): still behind and faded.
    let saved = Document::open(doc.save(false).unwrap(), "").unwrap();
    let after = saved.view(&lib).render_focused(saved.view(&lib).pages().unwrap()[0].id, 1.0, None, None).unwrap();
    assert_eq!(after.rgba, normal.rgba);
}
