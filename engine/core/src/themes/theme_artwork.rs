use std::fmt::Write as _;
use std::rc::Rc;

use crate::error::{Error, Result};
use crate::geometry::Matrix;
use crate::image::ImageStreams;
use crate::pages::Page;
use crate::render::DisplaySpace;
use crate::store::Transaction;
use crate::syntax::{Dict, Name, ObjId, Object, Stream};
use crate::themes::theme_pdf::THEME_MARKER_KEY;
use crate::themes::theme_spec::{BackgroundFit, ThemePalette, ThemeRole};

/// Build a native PDF vector Form XObject for one of the built-in parametric themes.
/// Artwork is drawn in top-down display coordinates `(0..w, 0..h)` and mapped into the
/// page's user space via the Form's `/Matrix` (`DisplaySpace::display_to_user`).
pub fn build_theme_form(
    transaction: &mut Transaction,
    page: &Page,
    theme_id: &str,
    palette: &ThemePalette,
    role: ThemeRole,
    texture: bool,
) -> Result<ObjId> {
    let (w, h) = page.display_size();
    let space = DisplaySpace::of(page)?;
    let to_user = space.display_to_user();

    let mut content = String::with_capacity(4096);
    let mut gstates = Dict::new();

    match theme_id {
        "flow-wave" => draw_flow_wave(&mut content, &mut gstates, w, h, palette, role, texture),
        "tech-corners" => draw_tech_corners(&mut content, &mut gstates, w, h, palette, role, texture),
        "corporate-wave" => draw_corporate_wave(&mut content, &mut gstates, w, h, palette, role, texture),
        other => return Err(Error::unsupported(format!("unknown built-in theme: {other}"))),
    }

    let mut resources = Dict::new();
    if !gstates.is_empty() {
        resources.insert("ExtGState", Object::Dict(gstates));
    }

    let dict: Dict = [
        ("Type", Object::Name(Name::from("XObject"))),
        ("Subtype", Object::Name(Name::from("Form"))),
        ("FormType", Object::Int(1)),
        ("BBox", Object::Array(vec![0.0, 0.0, w, h].into_iter().map(Object::Real).collect())),
        (
            "Matrix",
            Object::Array(
                [to_user.a, to_user.b, to_user.c, to_user.d, to_user.e, to_user.f]
                    .into_iter()
                    .map(Object::Real)
                    .collect(),
            ),
        ),
        ("Resources", Object::Dict(resources)),
        (THEME_MARKER_KEY, Object::Bool(true)),
    ]
    .into_iter()
    .map(|(k, v)| (Name::from(k), v))
    .collect();

    Ok(transaction.allocate(Object::Stream(Stream { dict, raw: Rc::from(content.into_bytes()) })))
}

/// Build a PDF Form XObject wrapping a custom raster image with cover/contain/stretch fit.
pub fn build_custom_image_form(
    transaction: &mut Transaction,
    page: &Page,
    streams: &ImageStreams,
    orientation: Matrix,
    natural_size: (f64, f64),
    fit: BackgroundFit,
) -> Result<ObjId> {
    let (pw, ph) = page.display_size();
    let space = DisplaySpace::of(page)?;
    let to_user = space.display_to_user();

    let image_id = streams.allocate(transaction);
    let (iw, ih) = (natural_size.0.max(1.0), natural_size.1.max(1.0));

    let (dx, dy, dw, dh) = match fit {
        BackgroundFit::Stretch => (0.0, 0.0, pw, ph),
        BackgroundFit::Cover => {
            let scale = (pw / iw).max(ph / ih);
            let dw = iw * scale;
            let dh = ih * scale;
            ((pw - dw) * 0.5, (ph - dh) * 0.5, dw, dh)
        }
        BackgroundFit::Contain => {
            let scale = (pw / iw).min(ph / ih);
            let dw = iw * scale;
            let dh = ih * scale;
            ((pw - dw) * 0.5, (ph - dh) * 0.5, dw, dh)
        }
    };

    // PDF images occupy unit square (0,0)-(1,1) with image bottom at y=0.
    // Display coordinates have y=0 at top, y=ph at bottom, so flip Y when placing.
    let placement = orientation.then(&Matrix::new(dw, 0.0, 0.0, -dh, dx, dy + dh));
    let mut content = String::new();
    let _ = writeln!(content, "q");
    let _ = writeln!(content, "0 0 {pw:.3} {ph:.3} re W n");
    let _ = writeln!(
        content,
        "{:.6} {:.6} {:.6} {:.6} {:.3} {:.3} cm",
        placement.a, placement.b, placement.c, placement.d, placement.e, placement.f
    );
    let _ = writeln!(content, "/ImBg Do");
    let _ = writeln!(content, "Q");

    let mut xobjects = Dict::new();
    xobjects.insert("ImBg", Object::Ref(image_id));
    let mut resources = Dict::new();
    resources.insert("XObject", Object::Dict(xobjects));

    let dict: Dict = [
        ("Type", Object::Name(Name::from("XObject"))),
        ("Subtype", Object::Name(Name::from("Form"))),
        ("FormType", Object::Int(1)),
        ("BBox", Object::Array(vec![0.0, 0.0, pw, ph].into_iter().map(Object::Real).collect())),
        (
            "Matrix",
            Object::Array(
                [to_user.a, to_user.b, to_user.c, to_user.d, to_user.e, to_user.f]
                    .into_iter()
                    .map(Object::Real)
                    .collect(),
            ),
        ),
        ("Resources", Object::Dict(resources)),
        (THEME_MARKER_KEY, Object::Bool(true)),
    ]
    .into_iter()
    .map(|(k, v)| (Name::from(k), v))
    .collect();

    Ok(transaction.allocate(Object::Stream(Stream { dict, raw: Rc::from(content.into_bytes()) })))
}

fn set_fill(out: &mut String, rgb: [f64; 3]) {
    let _ = writeln!(out, "{:.4} {:.4} {:.4} rg", rgb[0], rgb[1], rgb[2]);
}

fn set_stroke(out: &mut String, rgb: [f64; 3]) {
    let _ = writeln!(out, "{:.4} {:.4} {:.4} RG", rgb[0], rgb[1], rgb[2]);
}

fn register_alpha_gs(gstates: &mut Dict, key: &str, fill_alpha: f64, stroke_alpha: f64) {
    let dict: Dict = [
        ("Type", Object::Name(Name::from("ExtGState"))),
        ("ca", Object::Real(fill_alpha)),
        ("CA", Object::Real(stroke_alpha)),
    ]
    .into_iter()
    .map(|(k, v)| (Name::from(k), v))
    .collect();
    gstates.insert(key, Object::Dict(dict));
}

fn draw_wave_texture(out: &mut String, gstates: &mut Dict, w: f64, h: f64, rgb: [f64; 3]) {
    register_alpha_gs(gstates, "TexGS", 1.0, 0.055);
    let _ = writeln!(out, "q");
    let _ = writeln!(out, "/TexGS gs");
    set_stroke(out, rgb);
    let _ = writeln!(out, "0.65 w");
    let step_y = 14.0;
    let period = 68.0;
    let amp = 3.2;
    let mut y = -step_y;
    while y <= h + step_y {
        let _ = writeln!(out, "0 {y:.2} m");
        let mut x = 0.0;
        while x < w + period {
            let x1 = x + period * 0.25;
            let x2 = x + period * 0.75;
            let x3 = x + period;
            let _ = writeln!(out, "{x1:.2} {:.2} {x2:.2} {:.2} {x3:.2} {y:.2} c", y - amp, y + amp);
            x = x3;
        }
        let _ = writeln!(out, "S");
        y += step_y;
    }
    let _ = writeln!(out, "Q");
}

// Reference 1: Flow Wave (media_1798199918727_b0b400fc.jpg)
// Organic single top wave + sweeping bottom-right double ribbon.
fn draw_flow_wave(
    out: &mut String,
    gstates: &mut Dict,
    w: f64,
    h: f64,
    palette: &ThemePalette,
    role: ThemeRole,
    texture: bool,
) {
    if texture {
        draw_wave_texture(out, gstates, w, h, palette.primary);
    }

    let unit = w.min(h);
    let (top_left_drop, top_mid_y, top_dip_y, bot_band) = match role {
        ThemeRole::Cover => (unit * 0.25, unit * 0.07, unit * 0.19, unit * 0.34),
        ThemeRole::Divider => (unit * 0.18, unit * 0.05, unit * 0.14, unit * 0.24),
        ThemeRole::Closing => (unit * 0.14, unit * 0.04, unit * 0.11, unit * 0.42),
        ThemeRole::Content => (unit * 0.20, unit * 0.045, unit * 0.135, unit * 0.27),
    };

    // Subtle soft accent halo behind Cover/Divider
    if matches!(role, ThemeRole::Cover | ThemeRole::Divider) {
        register_alpha_gs(gstates, "SoftGS", 0.14, 0.14);
        let _ = writeln!(out, "q /SoftGS gs");
        set_fill(out, palette.secondary);
        let _ = writeln!(out, "0 0 m {w:.2} 0 l {w:.2} {:.2} l", top_dip_y + 18.0);
        let _ = writeln!(
            out,
            "{:.2} {:.2} {:.2} {:.2} 0 {:.2} c h f",
            w * 0.68,
            top_dip_y + 38.0,
            w * 0.28,
            top_mid_y + 8.0,
            top_left_drop + 20.0
        );
        let _ = writeln!(out, "Q");
    }

    // Main sweeping top wave (smooth tangent across inflection point)
    let _ = writeln!(out, "q");
    set_fill(out, palette.primary);
    let mid_x = w * 0.50;
    let mid_y = top_mid_y * 1.15;
    let slope_dx = w * 0.16;
    let slope_dy = top_mid_y * 0.55;
    let _ = writeln!(out, "0 0 m {w:.2} 0 l");
    let _ = writeln!(
        out,
        "{:.2} {:.2} {:.2} {:.2} {mid_x:.2} {mid_y:.2} c",
        w * 0.88,
        top_dip_y * 1.24,
        mid_x + slope_dx,
        mid_y + slope_dy
    );
    let _ = writeln!(
        out,
        "{:.2} {:.2} {:.2} {:.2} 0 {:.2} c h f",
        mid_x - slope_dx,
        mid_y - slope_dy,
        w * 0.14,
        top_mid_y * 0.35,
        top_left_drop
    );
    let _ = writeln!(out, "Q");

    // Divider center accent bar
    if role == ThemeRole::Divider {
        register_alpha_gs(gstates, "DivGS", 0.08, 0.08);
        let _ = writeln!(out, "q /DivGS gs");
        set_fill(out, palette.primary);
        let bar_y = h * 0.34;
        let bar_h = h * 0.26;
        let _ = writeln!(out, "0 {bar_y:.2} {w:.2} {bar_h:.2} re f");
        let _ = writeln!(out, "Q");
        let _ = writeln!(out, "q");
        set_fill(out, palette.accent);
        let _ = writeln!(out, "0 {bar_y:.2} 8 {bar_h:.2} re f");
        let _ = writeln!(out, "Q");
    }

    // Bottom-right sweeping primary wave mass
    let _ = writeln!(out, "q");
    set_fill(out, palette.primary);
    let _ = writeln!(out, "0 {h:.2} m");
    let _ = writeln!(
        out,
        "{:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c",
        w * 0.14,
        h - bot_band * 0.22,
        w * 0.56,
        h - bot_band * 0.12,
        w * 0.80,
        h - bot_band * 0.54
    );
    let _ = writeln!(
        out,
        "{:.2} {:.2} {:.2} {:.2} {w:.2} {:.2} c",
        w * 0.92,
        h - bot_band * 0.74,
        w * 0.97,
        h - bot_band * 0.94,
        h - bot_band * 1.16
    );
    let _ = writeln!(out, "{w:.2} {h:.2} l h f");
    let _ = writeln!(out, "Q");

    // Second thin sweeping ribbon floating above the bottom wave (signature of reference #1)
    let gap = unit * 0.022;
    let ribbon = unit * 0.026;
    let _ = writeln!(out, "q");
    set_fill(out, palette.primary);
    let _ = writeln!(out, "0 {h:.2} m");
    // Upper edge of floating ribbon
    let _ = writeln!(
        out,
        "{:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c",
        w * 0.14,
        h - bot_band * 0.22 - gap - ribbon * 1.3,
        w * 0.55,
        h - bot_band * 0.16 - gap - ribbon * 1.4,
        w * 0.79,
        h - bot_band * 0.62 - gap - ribbon * 1.2
    );
    let _ = writeln!(
        out,
        "{:.2} {:.2} {:.2} {:.2} {w:.2} {:.2} c",
        w * 0.91,
        h - bot_band * 0.84 - gap - ribbon,
        w * 0.96,
        h - bot_band * 1.08 - gap - ribbon,
        h - bot_band * 1.36 - gap - ribbon
    );
    // Step down along right edge
    let _ = writeln!(out, "{w:.2} {:.2} l", h - bot_band * 1.36 - gap);
    // Lower edge back to bottom-left
    let _ = writeln!(
        out,
        "{:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c",
        w * 0.96,
        h - bot_band * 1.06 - gap,
        w * 0.91,
        h - bot_band * 0.82 - gap,
        w * 0.79,
        h - bot_band * 0.58 - gap
    );
    let _ = writeln!(
        out,
        "{:.2} {:.2} {:.2} {:.2} 0 {h:.2} c h f",
        w * 0.55,
        h - bot_band * 0.15 - gap,
        w * 0.14,
        h - bot_band * 0.21 - gap
    );
    let _ = writeln!(out, "Q");
}

// Reference 2: Tech Corners (media_1798199918674_7aa4deba.avif)
// Angled dark corner bars, layered cyan/blue arcs, top/bottom hairline rules + rounded pill bars, subtle wave texture.
fn draw_tech_corners(
    out: &mut String,
    gstates: &mut Dict,
    w: f64,
    h: f64,
    palette: &ThemePalette,
    role: ThemeRole,
    texture: bool,
) {
    if texture {
        draw_wave_texture(out, gstates, w, h, palette.muted);
    }

    let unit = w.min(h);
    let scale: f64 = match role {
        ThemeRole::Cover => 1.24,
        ThemeRole::Divider => 1.08,
        ThemeRole::Closing => 1.18,
        ThemeRole::Content => 1.0,
    };
    let bar_h = (unit * 0.024 * scale.min(1.1)).clamp(10.0, 20.0);
    let top_line_y = bar_h * 0.52;
    let bot_line_y = h - bar_h * 0.52;
    let pill_w = w * 0.54;
    let pill_x_top = w * 0.16;
    let pill_x_bot = w * 0.30;
    let corner_span = unit * 0.24 * scale;
    let corner_drop = unit * 0.22 * scale;
    let arc_w = unit * 0.125 * scale;
    let arc_h = unit * 0.31 * scale;

    // Top-left blue & cyan arcs (under dark bar)
    let _ = writeln!(out, "q");
    set_fill(out, palette.secondary);
    let _ = writeln!(out, "0 0 m {arc_w:.2} 0 l");
    let _ = writeln!(
        out,
        "{:.2} {:.2} {:.2} {:.2} 0 {arc_h:.2} c h f",
        arc_w * 0.96,
        arc_h * 0.52,
        arc_w * 0.62,
        arc_h * 0.80
    );
    let _ = writeln!(out, "Q");

    let _ = writeln!(out, "q");
    set_fill(out, palette.primary);
    let _ = writeln!(out, "0 0 m {:.2} 0 l", arc_w * 0.72);
    let _ = writeln!(
        out,
        "{:.2} {:.2} {:.2} {:.2} 0 {:.2} c h f",
        arc_w * 0.70,
        arc_h * 0.42,
        arc_w * 0.42,
        arc_h * 0.64,
        arc_h * 0.82
    );
    let _ = writeln!(out, "Q");

    // Top hairline + rounded cyan pill bar
    let _ = writeln!(out, "q");
    set_fill(out, palette.primary);
    draw_rounded_pill(out, pill_x_top, 0.0, pill_w, bar_h, bar_h * 0.5);
    let _ = writeln!(out, "Q");

    let _ = writeln!(out, "q");
    set_stroke(out, palette.dark);
    let _ = writeln!(out, "1.35 w 0 {top_line_y:.2} m {w:.2} {top_line_y:.2} l S");
    let _ = writeln!(out, "Q");

    // Top-left dark angled corner bar + subtle inner bevel highlight
    let _ = writeln!(out, "q");
    set_fill(out, palette.dark);
    let _ = writeln!(out, "0 0 m {corner_span:.2} 0 l 0 {corner_drop:.2} l h f");
    let _ = writeln!(out, "Q");

    register_alpha_gs(gstates, "BevelGS", 0.14, 0.20);
    let _ = writeln!(out, "q /BevelGS gs");
    set_stroke(out, palette.surface);
    let _ = writeln!(
        out,
        "1.2 w {:.2} 0 m {:.2} {:.2} l 0 {:.2} l S",
        corner_span * 0.54,
        corner_span * 0.26,
        corner_drop * 0.34,
        corner_drop * 0.60
    );
    let _ = writeln!(out, "Q");

    // Bottom-right blue & cyan arcs (mirror)
    let _ = writeln!(out, "q");
    set_fill(out, palette.secondary);
    let _ = writeln!(out, "{w:.2} {h:.2} m {:.2} {h:.2} l", w - arc_w);
    let _ = writeln!(
        out,
        "{:.2} {:.2} {:.2} {:.2} {w:.2} {:.2} c h f",
        w - arc_w * 0.96,
        h - arc_h * 0.52,
        w - arc_w * 0.62,
        h - arc_h * 0.80,
        h - arc_h
    );
    let _ = writeln!(out, "Q");

    let _ = writeln!(out, "q");
    set_fill(out, palette.primary);
    let _ = writeln!(out, "{w:.2} {h:.2} m {:.2} {h:.2} l", w - arc_w * 0.72);
    let _ = writeln!(
        out,
        "{:.2} {:.2} {:.2} {:.2} {w:.2} {:.2} c h f",
        w - arc_w * 0.70,
        h - arc_h * 0.42,
        w - arc_w * 0.42,
        h - arc_h * 0.64,
        h - arc_h * 0.82
    );
    let _ = writeln!(out, "Q");

    // Bottom hairline + rounded cyan pill bar
    let _ = writeln!(out, "q");
    set_fill(out, palette.primary);
    draw_rounded_pill(out, pill_x_bot, h - bar_h, pill_w, bar_h, bar_h * 0.5);
    let _ = writeln!(out, "Q");

    let _ = writeln!(out, "q");
    set_stroke(out, palette.dark);
    let _ = writeln!(out, "1.35 w 0 {bot_line_y:.2} m {w:.2} {bot_line_y:.2} l S");
    let _ = writeln!(out, "Q");

    // Bottom-right dark angled corner bar + subtle bevel line
    let _ = writeln!(out, "q");
    set_fill(out, palette.dark);
    let _ = writeln!(out, "{w:.2} {h:.2} m {:.2} {h:.2} l {w:.2} {:.2} l h f", w - corner_span, h - corner_drop);
    let _ = writeln!(out, "Q");

    let _ = writeln!(out, "q /BevelGS gs");
    set_stroke(out, palette.surface);
    let _ = writeln!(
        out,
        "1.2 w {:.2} {h:.2} m {:.2} {:.2} l {w:.2} {:.2} l S",
        w - corner_span * 0.54,
        w - corner_span * 0.26,
        h - corner_drop * 0.34,
        h - corner_drop * 0.60
    );
    let _ = writeln!(out, "Q");

    // Extra structural panel for Cover / Divider
    if role == ThemeRole::Divider {
        register_alpha_gs(gstates, "PanelGS", 0.065, 0.25);
        let _ = writeln!(out, "q /PanelGS gs");
        set_fill(out, palette.dark);
        let _ = writeln!(out, "0 {:.2} {w:.2} {:.2} re f", h * 0.36, h * 0.24);
        let _ = writeln!(out, "Q");
        let _ = writeln!(out, "q");
        set_fill(out, palette.primary);
        let _ = writeln!(out, "{:.2} {:.2} {:.2} 4 re f", w * 0.12, h * 0.36, w * 0.28);
        let _ = writeln!(out, "Q");
    } else if role == ThemeRole::Cover {
        register_alpha_gs(gstates, "CoverGS", 0.04, 0.20);
        let _ = writeln!(out, "q /CoverGS gs");
        set_fill(out, palette.primary);
        let _ = writeln!(out, "{:.2} {:.2} {:.2} {:.2} re f", w * 0.10, h * 0.28, w * 0.012, h * 0.38);
        let _ = writeln!(out, "Q");
    }
}

fn draw_rounded_pill(out: &mut String, x: f64, y: f64, width: f64, height: f64, radius: f64) {
    let r = radius.min(width * 0.5).min(height * 0.5);
    let k = 0.55228475 * r;
    let x1 = x + width;
    let y1 = y + height;
    let _ = writeln!(out, "{:.2} {y:.2} m", x + r);
    let _ = writeln!(out, "{:.2} {y:.2} l", x1 - r);
    let _ = writeln!(out, "{:.2} {y:.2} {x1:.2} {:.2} {x1:.2} {:.2} c", x1 - r + k, y + r - k, y + r);
    let _ = writeln!(out, "{x1:.2} {:.2} l", y1 - r);
    let _ = writeln!(out, "{x1:.2} {:.2} {:.2} {y1:.2} {:.2} {y1:.2} c", y1 - r + k, x1 - r + k, x1 - r);
    let _ = writeln!(out, "{:.2} {y1:.2} l", x + r);
    let _ = writeln!(out, "{:.2} {y1:.2} {x:.2} {:.2} {x:.2} {:.2} c", x + r - k, y1 - r + k, y1 - r);
    let _ = writeln!(out, "{x:.2} {:.2} l", y + r);
    let _ = writeln!(out, "{x:.2} {:.2} {:.2} {y:.2} {:.2} {y:.2} c h f", y + r - k, x + r - k, x + r);
}

// Reference 3: Corporate Dual-Tone Wave (media_1798199918684_6be7dcab.avif)
// Overlapping deep secondary + vibrant primary sweeping arcs at top and bottom.
fn draw_corporate_wave(
    out: &mut String,
    gstates: &mut Dict,
    w: f64,
    h: f64,
    palette: &ThemePalette,
    role: ThemeRole,
    texture: bool,
) {
    if texture {
        draw_wave_texture(out, gstates, w, h, palette.primary);
    }

    let unit = w.min(h);
    let (top_h, bot_h) = match role {
        ThemeRole::Cover => (unit * 0.25, unit * 0.28),
        ThemeRole::Divider => (unit * 0.19, unit * 0.19),
        ThemeRole::Closing => (unit * 0.14, unit * 0.30),
        ThemeRole::Content => (unit * 0.175, unit * 0.175),
    };

    // Top-left primary teal sweep (behind deep navy arc)
    let _ = writeln!(out, "q");
    set_fill(out, palette.primary);
    let _ = writeln!(out, "0 0 m {w:.2} 0 l {w:.2} {:.2} l", top_h * 0.30);
    let _ = writeln!(
        out,
        "{:.2} {:.2} {:.2} {:.2} 0 {:.2} c h f",
        w * 0.56,
        top_h * 0.28,
        w * 0.26,
        top_h * 0.42,
        top_h * 0.85
    );
    let _ = writeln!(out, "Q");

    // Top dominant dark/secondary arc sweeping across to right
    let _ = writeln!(out, "q");
    set_fill(out, palette.secondary);
    let _ = writeln!(out, "0 0 m {w:.2} 0 l {w:.2} {:.2} l", top_h * 1.15);
    let _ = writeln!(
        out,
        "{:.2} {:.2} {:.2} {:.2} 0 {:.2} c h f",
        w * 0.62,
        top_h * 0.08,
        w * 0.24,
        top_h * 0.48,
        top_h * 1.16
    );
    let _ = writeln!(out, "Q");

    // Crisp overlapping teal wing at top-left
    let _ = writeln!(out, "q");
    set_fill(out, palette.primary);
    let _ = writeln!(out, "0 0 m {:.2} 0 l", w * 0.66);
    let _ = writeln!(
        out,
        "{:.2} {:.2} {:.2} {:.2} 0 {:.2} c h f",
        w * 0.44,
        top_h * 0.24,
        w * 0.20,
        top_h * 0.42,
        top_h * 0.90
    );
    let _ = writeln!(out, "Q");

    // Divider middle framing band
    if role == ThemeRole::Divider {
        register_alpha_gs(gstates, "CorpDivGS", 0.08, 0.08);
        let _ = writeln!(out, "q /CorpDivGS gs");
        set_fill(out, palette.secondary);
        let _ = writeln!(out, "0 {:.2} {w:.2} {:.2} re f", h * 0.35, h * 0.26);
        let _ = writeln!(out, "Q");
        let _ = writeln!(out, "q");
        set_fill(out, palette.primary);
        let _ = writeln!(out, "0 {:.2} {w:.2} 3 re f", h * 0.35);
        let _ = writeln!(out, "0 {:.2} {w:.2} 3 re f", h * 0.61);
        let _ = writeln!(out, "Q");
    }

    // Bottom-right teal sweep (180-deg symmetric mirror of top-left teal sweep)
    let _ = writeln!(out, "q");
    set_fill(out, palette.primary);
    let _ = writeln!(out, "{w:.2} {h:.2} m 0 {h:.2} l 0 {:.2} l", h - bot_h * 0.30);
    let _ = writeln!(
        out,
        "{:.2} {:.2} {:.2} {:.2} {w:.2} {:.2} c h f",
        w * 0.44,
        h - bot_h * 0.28,
        w * 0.74,
        h - bot_h * 0.42,
        h - bot_h * 0.85
    );
    let _ = writeln!(out, "Q");

    // Bottom dominant dark/secondary arc (180-deg symmetric mirror of top arc)
    let _ = writeln!(out, "q");
    set_fill(out, palette.secondary);
    let _ = writeln!(out, "{w:.2} {h:.2} m 0 {h:.2} l 0 {:.2} l", h - bot_h * 1.15);
    let _ = writeln!(
        out,
        "{:.2} {:.2} {:.2} {:.2} {w:.2} {:.2} c h f",
        w * 0.38,
        h - bot_h * 0.08,
        w * 0.76,
        h - bot_h * 0.48,
        h - bot_h * 1.16
    );
    let _ = writeln!(out, "Q");

    // Bottom-right overlapping teal wing (180-deg symmetric mirror of top-left wing)
    let _ = writeln!(out, "q");
    set_fill(out, palette.primary);
    let _ = writeln!(out, "{w:.2} {h:.2} m {:.2} {h:.2} l", w * 0.34);
    let _ = writeln!(
        out,
        "{:.2} {:.2} {:.2} {:.2} {w:.2} {:.2} c h f",
        w * 0.56,
        h - bot_h * 0.24,
        w * 0.80,
        h - bot_h * 0.42,
        h - bot_h * 0.90
    );
    let _ = writeln!(out, "Q");
}
