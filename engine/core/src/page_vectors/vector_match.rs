use std::collections::BTreeSet;

use crate::content::PaintKind;
use crate::error::Result;
use crate::page_images::ImageFrame;
use crate::page_vectors::placed_vector::{DisplaySegment, PlacedVector};
use crate::pages::{Page, PageId, PageTree};
use crate::store::ObjectStore;

const SIZE_TOLERANCE_PT: f64 = 0.75;
const POINT_TOLERANCE_PT: f64 = 0.75;
const WIDTH_TOLERANCE_PT: f64 = 0.3;
const COLOR_TOLERANCE: f64 = 0.02;
const DASH_TOLERANCE_PT: f64 = 0.5;
const NORM_POINT_TOLERANCE: f64 = 0.03;
const ASPECT_TOLERANCE_SHARE: f64 = 0.05;
const TEMPLATE_OFFSET_MIN_TOLERANCE_PT: f64 = 2.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VectorMatchScope {
    SamePosition,
    Anywhere,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VectorMatchStrictness {
    Exact,
    SameShapeSize,
    ScaledShape,
}

#[derive(Clone, Debug)]
pub struct VectorMatchOptions {
    pub scope: VectorMatchScope,
    pub strictness: VectorMatchStrictness,
    pub position_tolerance: f64,
    pub page_ids: Option<Vec<PageId>>,
}

impl Default for VectorMatchOptions {
    fn default() -> Self {
        Self {
            scope: VectorMatchScope::SamePosition,
            strictness: VectorMatchStrictness::Exact,
            position_tolerance: 4.0,
            page_ids: None,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct VectorGroupMatch {
    pub page: PageId,
    pub indices: Vec<usize>,
    pub frame: ImageFrame,
}

pub fn find_matching_vectors(
    store: &ObjectStore,
    source_page: &Page,
    source_indices: &[usize],
    options: &VectorMatchOptions,
) -> Result<Vec<VectorGroupMatch>> {
    let source_all = PlacedVector::on_page(store, source_page)?;
    let template: Vec<&PlacedVector> = source_indices.iter().filter_map(|&idx| source_all.get(idx)).collect();
    if template.is_empty() {
        return Ok(Vec::new());
    }
    let source_size = source_page.display_size();
    let allowed: Option<BTreeSet<PageId>> =
        options.page_ids.as_ref().map(|ids| ids.iter().copied().collect());

    let mut results = Vec::new();
    for current in PageTree::new(store).pages()? {
        if let Some(allowed) = &allowed
            && !allowed.contains(&current.id)
        {
            continue;
        }
        let target_size = current.display_size();
        let candidates = PlacedVector::on_page(store, &current)?;
        if template.len() == 1 {
            let anchor = template[0];
            for (index, candidate) in candidates.iter().enumerate() {
                if !shapes_match(anchor, candidate, options.strictness) {
                    continue;
                }
                if options.scope == VectorMatchScope::SamePosition
                    && !same_edge_position(&anchor.frame, source_size, &candidate.frame, target_size, options.position_tolerance)
                {
                    continue;
                }
                results.push(VectorGroupMatch { page: current.id, indices: vec![index], frame: candidate.frame });
            }
        } else {
            let matched = match_template_on_page(
                current.id,
                &template,
                source_size,
                &candidates,
                target_size,
                options,
            );
            results.extend(matched);
        }
    }
    Ok(results)
}

fn match_template_on_page(
    page_id: PageId,
    template: &[&PlacedVector],
    source_size: (f64, f64),
    candidates: &[PlacedVector],
    target_size: (f64, f64),
    options: &VectorMatchOptions,
) -> Vec<VectorGroupMatch> {
    let mut matches = Vec::new();
    let mut used = vec![false; candidates.len()];
    let anchor = template[0];
    let offset_tol = options.position_tolerance.max(TEMPLATE_OFFSET_MIN_TOLERANCE_PT);

    for (anchor_idx, anchor_cand) in candidates.iter().enumerate() {
        if used[anchor_idx] || !shapes_match(anchor, anchor_cand, options.strictness) {
            continue;
        }
        if options.scope == VectorMatchScope::SamePosition
            && !same_edge_position(&anchor.frame, source_size, &anchor_cand.frame, target_size, options.position_tolerance)
        {
            continue;
        }

        let scale_x = if options.strictness == VectorMatchStrictness::ScaledShape && anchor.frame.width > 0.5 {
            anchor_cand.frame.width / anchor.frame.width
        } else {
            1.0
        };
        let scale_y = if options.strictness == VectorMatchStrictness::ScaledShape && anchor.frame.height > 0.5 {
            anchor_cand.frame.height / anchor.frame.height
        } else {
            1.0
        };

        let mut group = vec![anchor_idx];
        let mut group_used = used.clone();
        group_used[anchor_idx] = true;
        let mut complete = true;

        for member in &template[1..] {
            let expected_x = anchor_cand.frame.x + (member.frame.x - anchor.frame.x) * scale_x;
            let expected_y = anchor_cand.frame.y + (member.frame.y - anchor.frame.y) * scale_y;
            let found = candidates.iter().enumerate().find(|(cand_idx, cand)| {
                !group_used[*cand_idx]
                    && shapes_match(member, cand, options.strictness)
                    && (cand.frame.x - expected_x).abs() <= offset_tol
                    && (cand.frame.y - expected_y).abs() <= offset_tol
            });
            match found {
                Some((cand_idx, _)) => {
                    group_used[cand_idx] = true;
                    group.push(cand_idx);
                }
                None => {
                    complete = false;
                    break;
                }
            }
        }

        if complete {
            group.sort_unstable();
            let frame = union_frame(group.iter().map(|&idx| &candidates[idx].frame));
            for &idx in &group {
                used[idx] = true;
            }
            matches.push(VectorGroupMatch { page: page_id, indices: group, frame });
        }
    }
    matches
}

pub(crate) fn shapes_match(a: &PlacedVector, b: &PlacedVector, strictness: VectorMatchStrictness) -> bool {
    if a.shape_kind != b.shape_kind {
        return false;
    }
    if strictness == VectorMatchStrictness::Exact
        && let (Some(left), Some(right)) = (a.scope, b.scope)
        && left == right
        && a.paint_ordinal == b.paint_ordinal
    {
        return true;
    }

    match strictness {
        VectorMatchStrictness::Exact => {
            style_matches(a, b) && size_matches(&a.frame, &b.frame) && segments_match_absolute(a, b)
        }
        VectorMatchStrictness::SameShapeSize => {
            size_matches(&a.frame, &b.frame) && segments_match_absolute(a, b)
        }
        VectorMatchStrictness::ScaledShape => {
            if a.shape_kind == crate::page_vectors::placed_vector::VectorShapeKind::Line {
                line_orientation_matches(a, b)
            } else {
                aspect_matches(&a.frame, &b.frame) && segments_match_normalized(a, b)
            }
        }
    }
}

fn line_orientation_matches(a: &PlacedVector, b: &PlacedVector) -> bool {
    let angle_of = |vector: &PlacedVector| -> Option<f64> {
        let mut iter = vector.display_segments.iter();
        let (Some(DisplaySegment::MoveTo { x: x0, y: y0 }), Some(DisplaySegment::LineTo { x: x1, y: y1 })) =
            (iter.next(), iter.next())
        else {
            return None;
        };
        let mut angle = (y1 - y0).atan2(x1 - x0);
        if angle < 0.0 {
            angle += std::f64::consts::PI;
        }
        Some(angle)
    };
    let (Some(aa), Some(ab)) = (angle_of(a), angle_of(b)) else { return false };
    let diff = (aa - ab).abs();
    diff.min(std::f64::consts::PI - diff) <= 0.08
}

fn style_matches(a: &PlacedVector, b: &PlacedVector) -> bool {
    if a.style.paint != b.style.paint || a.style.even_odd != b.style.even_odd || a.style.closed != b.style.closed {
        return false;
    }
    if matches!(a.style.paint, PaintKind::Stroke | PaintKind::FillStroke) {
        if (a.stroke_width_display - b.stroke_width_display).abs() > WIDTH_TOLERANCE_PT {
            return false;
        }
        if !colors_match(a.style.stroke_color, b.style.stroke_color) {
            return false;
        }
        if !dash_matches(&a.style.dash, &b.style.dash) {
            return false;
        }
    }
    if matches!(a.style.paint, PaintKind::Fill | PaintKind::FillStroke)
        && !colors_match(a.style.fill_color, b.style.fill_color)
    {
        return false;
    }
    true
}

fn colors_match(a: Option<[f64; 3]>, b: Option<[f64; 3]>) -> bool {
    match (a, b) {
        (Some(x), Some(y)) => (0..3).all(|i| (x[i] - y[i]).abs() <= COLOR_TOLERANCE),
        (None, None) => true,
        _ => false,
    }
}

fn dash_matches(a: &[f64], b: &[f64]) -> bool {
    a.len() == b.len() && a.iter().zip(b).all(|(x, y)| (x - y).abs() <= DASH_TOLERANCE_PT)
}

fn size_matches(a: &ImageFrame, b: &ImageFrame) -> bool {
    (a.width - b.width).abs() <= SIZE_TOLERANCE_PT && (a.height - b.height).abs() <= SIZE_TOLERANCE_PT
}

fn aspect_matches(a: &ImageFrame, b: &ImageFrame) -> bool {
    let ra = a.width.max(0.5) / a.height.max(0.5);
    let rb = b.width.max(0.5) / b.height.max(0.5);
    (ra - rb).abs() <= ra.max(rb) * ASPECT_TOLERANCE_SHARE
}

pub(crate) fn same_edge_position(
    a: &ImageFrame,
    a_page: (f64, f64),
    b: &ImageFrame,
    b_page: (f64, f64),
    tolerance: f64,
) -> bool {
    let a_cx = a.x + a.width / 2.0;
    let a_cy = a.y + a.height / 2.0;
    let dx = if a_cx <= a_page.0 / 2.0 {
        (a.x - b.x).abs()
    } else {
        ((a_page.0 - (a.x + a.width)) - (b_page.0 - (b.x + b.width))).abs()
    };
    let dy = if a_cy <= a_page.1 / 2.0 {
        (a.y - b.y).abs()
    } else {
        ((a_page.1 - (a.y + a.height)) - (b_page.1 - (b.y + b.height))).abs()
    };
    dx <= tolerance && dy <= tolerance
}

fn segments_match_absolute(a: &PlacedVector, b: &PlacedVector) -> bool {
    if a.display_segments.len() != b.display_segments.len() {
        return false;
    }
    let close_pt = |ax: f64, ay: f64, bx: f64, by: f64| {
        ((ax - a.frame.x) - (bx - b.frame.x)).abs() <= POINT_TOLERANCE_PT
            && ((ay - a.frame.y) - (by - b.frame.y)).abs() <= POINT_TOLERANCE_PT
    };
    a.display_segments.iter().zip(&b.display_segments).all(|(sa, sb)| match (sa, sb) {
        (DisplaySegment::MoveTo { x: ax, y: ay }, DisplaySegment::MoveTo { x: bx, y: by })
        | (DisplaySegment::LineTo { x: ax, y: ay }, DisplaySegment::LineTo { x: bx, y: by }) => {
            close_pt(*ax, *ay, *bx, *by)
        }
        (
            DisplaySegment::CubicTo { x1: ax1, y1: ay1, x2: ax2, y2: ay2, x: ax, y: ay },
            DisplaySegment::CubicTo { x1: bx1, y1: by1, x2: bx2, y2: by2, x: bx, y: by },
        ) => close_pt(*ax1, *ay1, *bx1, *by1) && close_pt(*ax2, *ay2, *bx2, *by2) && close_pt(*ax, *ay, *bx, *by),
        (DisplaySegment::Close, DisplaySegment::Close) => true,
        _ => false,
    })
}

fn segments_match_normalized(a: &PlacedVector, b: &PlacedVector) -> bool {
    if a.display_segments.len() != b.display_segments.len() {
        return false;
    }
    let (aw, ah) = (a.frame.width.max(1.0), a.frame.height.max(1.0));
    let (bw, bh) = (b.frame.width.max(1.0), b.frame.height.max(1.0));
    let close_norm = |ax: f64, ay: f64, bx: f64, by: f64| {
        (((ax - a.frame.x) / aw) - ((bx - b.frame.x) / bw)).abs() <= NORM_POINT_TOLERANCE
            && (((ay - a.frame.y) / ah) - ((by - b.frame.y) / bh)).abs() <= NORM_POINT_TOLERANCE
    };
    a.display_segments.iter().zip(&b.display_segments).all(|(sa, sb)| match (sa, sb) {
        (DisplaySegment::MoveTo { x: ax, y: ay }, DisplaySegment::MoveTo { x: bx, y: by })
        | (DisplaySegment::LineTo { x: ax, y: ay }, DisplaySegment::LineTo { x: bx, y: by }) => {
            close_norm(*ax, *ay, *bx, *by)
        }
        (
            DisplaySegment::CubicTo { x1: ax1, y1: ay1, x2: ax2, y2: ay2, x: ax, y: ay },
            DisplaySegment::CubicTo { x1: bx1, y1: by1, x2: bx2, y2: by2, x: bx, y: by },
        ) => {
            close_norm(*ax1, *ay1, *bx1, *by1)
                && close_norm(*ax2, *ay2, *bx2, *by2)
                && close_norm(*ax, *ay, *bx, *by)
        }
        (DisplaySegment::Close, DisplaySegment::Close) => true,
        _ => false,
    })
}

pub(crate) fn union_frame<'a>(frames: impl Iterator<Item = &'a ImageFrame>) -> ImageFrame {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for frame in frames {
        min_x = min_x.min(frame.x);
        min_y = min_y.min(frame.y);
        max_x = max_x.max(frame.x + frame.width);
        max_y = max_y.max(frame.y + frame.height);
    }
    ImageFrame {
        x: min_x,
        y: min_y,
        width: (max_x - min_x).max(0.5),
        height: (max_y - min_y).max(0.5),
        angle: 0.0,
    }
}
