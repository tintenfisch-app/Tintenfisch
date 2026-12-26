use std::fmt::Write as _;

use crate::content::PaintKind;
use crate::error::{Error, Result};
use crate::geometry::Matrix;
use crate::page_vectors::placed_vector::{DisplaySegment, PlacedVector};

#[derive(Clone, Debug, PartialEq)]
pub struct SvgShape {
    pub segments: Vec<DisplaySegment>,
    pub stroke_color: Option<[f64; 3]>,
    pub fill_color: Option<[f64; 3]>,
    pub line_width: f64,
    pub dash: Vec<f64>,
    pub even_odd: bool,
    pub closed: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ParsedSvg {
    pub width: f64,
    pub height: f64,
    pub shapes: Vec<SvgShape>,
}

pub fn export_svg(vectors: &[&PlacedVector]) -> String {
    if vectors.is_empty() {
        return String::from("<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 100 100\"></svg>");
    }
    let min_x = vectors.iter().map(|v| v.frame.x).fold(f64::INFINITY, f64::min);
    let min_y = vectors.iter().map(|v| v.frame.y).fold(f64::INFINITY, f64::min);
    let max_x = vectors.iter().map(|v| v.frame.x + v.frame.width).fold(f64::NEG_INFINITY, f64::max);
    let max_y = vectors.iter().map(|v| v.frame.y + v.frame.height).fold(f64::NEG_INFINITY, f64::max);
    let width = (max_x - min_x).max(1.0);
    let height = (max_y - min_y).max(1.0);

    let mut out = format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{width:.2}\" height=\"{height:.2}\" viewBox=\"{min_x:.2} {min_y:.2} {width:.2} {height:.2}\">\n"
    );
    for vector in vectors {
        let fill = match (vector.style.paint, vector.style.fill_color) {
            (PaintKind::Fill | PaintKind::FillStroke, Some(rgb)) => hex_color(rgb),
            _ => String::from("none"),
        };
        let stroke = match (vector.style.paint, vector.style.stroke_color) {
            (PaintKind::Stroke | PaintKind::FillStroke, Some(rgb)) => hex_color(rgb),
            _ => String::from("none"),
        };
        let _ = write!(out, "  <path d=\"{}\" fill=\"{fill}\" stroke=\"{stroke}\"", vector.svg_d);
        if matches!(vector.style.paint, PaintKind::Stroke | PaintKind::FillStroke) {
            let _ = write!(out, " stroke-width=\"{:.2}\"", vector.stroke_width_display);
            if !vector.style.dash.is_empty() {
                let dash: Vec<String> = vector.style.dash.iter().map(|d| format!("{d:.2}")).collect();
                let _ = write!(out, " stroke-dasharray=\"{}\"", dash.join(" "));
            }
        }
        if vector.style.even_odd && matches!(vector.style.paint, PaintKind::Fill | PaintKind::FillStroke) {
            out.push_str(" fill-rule=\"evenodd\"");
        }
        out.push_str("/>\n");
    }
    out.push_str("</svg>");
    out
}

pub fn parse_svg(source: &str) -> Result<ParsedSvg> {
    let mut shapes = Vec::new();
    let mut view_box: Option<[f64; 4]> = None;
    let mut width = 100.0;
    let mut height = 100.0;
    let mut cursor = source;

    while let Some(start) = cursor.find('<') {
        let rest = &cursor[start + 1..];
        if rest.starts_with("!--") {
            let Some(end) = rest.find("-->") else { break };
            cursor = &rest[end + 3..];
            continue;
        }
        if rest.starts_with('?') || rest.starts_with('!') || rest.starts_with('/') {
            let Some(end) = rest.find('>') else { break };
            cursor = &rest[end + 1..];
            continue;
        }
        let Some(end) = rest.find('>') else { break };
        let tag_body = rest[..end].trim_end_matches('/').trim();
        cursor = &rest[end + 1..];

        let split_at = tag_body.find(char::is_whitespace).unwrap_or(tag_body.len());
        let name = &tag_body[..split_at];
        let attrs = &tag_body[split_at..];

        match name {
            "svg" => {
                if let Some(vb) = attr(attrs, "viewBox") {
                    let nums = parse_numbers(&vb);
                    if let [x, y, w, h] = nums[..]
                        && w > 0.0
                        && h > 0.0
                    {
                        view_box = Some([x, y, w, h]);
                        width = w;
                        height = h;
                    }
                }
                if view_box.is_none() {
                    if let Some(w) = attr(attrs, "width").and_then(|v| parse_numbers(&v).first().copied()) {
                        width = w.max(1.0);
                    }
                    if let Some(h) = attr(attrs, "height").and_then(|v| parse_numbers(&v).first().copied()) {
                        height = h.max(1.0);
                    }
                }
            }
            "path" => {
                if let Some(d) = attr(attrs, "d") {
                    let (segments, closed) = parse_path_d(&d);
                    if !segments.is_empty() {
                        shapes.push(shape_from_attrs(attrs, segments, closed));
                    }
                }
            }
            "line" => {
                let x1 = num_attr(attrs, "x1", 0.0);
                let y1 = num_attr(attrs, "y1", 0.0);
                let x2 = num_attr(attrs, "x2", 0.0);
                let y2 = num_attr(attrs, "y2", 0.0);
                let segments = vec![DisplaySegment::MoveTo { x: x1, y: y1 }, DisplaySegment::LineTo { x: x2, y: y2 }];
                let mut shape = shape_from_attrs(attrs, segments, false);
                if shape.stroke_color.is_none() {
                    shape.stroke_color = Some([0.0, 0.0, 0.0]);
                }
                shape.fill_color = None;
                shapes.push(shape);
            }
            "rect" => {
                let x = num_attr(attrs, "x", 0.0);
                let y = num_attr(attrs, "y", 0.0);
                let w = num_attr(attrs, "width", 0.0);
                let h = num_attr(attrs, "height", 0.0);
                if w > 0.0 && h > 0.0 {
                    let segments = vec![
                        DisplaySegment::MoveTo { x, y },
                        DisplaySegment::LineTo { x: x + w, y },
                        DisplaySegment::LineTo { x: x + w, y: y + h },
                        DisplaySegment::LineTo { x, y: y + h },
                        DisplaySegment::Close,
                    ];
                    shapes.push(shape_from_attrs(attrs, segments, true));
                }
            }
            "polyline" | "polygon" => {
                if let Some(points_str) = attr(attrs, "points") {
                    let nums = parse_numbers(&points_str);
                    let mut segments = Vec::new();
                    for pair in nums.as_chunks::<2>().0 {
                        if segments.is_empty() {
                            segments.push(DisplaySegment::MoveTo { x: pair[0], y: pair[1] });
                        } else {
                            segments.push(DisplaySegment::LineTo { x: pair[0], y: pair[1] });
                        }
                    }
                    let closed = name == "polygon";
                    if closed && !segments.is_empty() {
                        segments.push(DisplaySegment::Close);
                    }
                    if !segments.is_empty() {
                        shapes.push(shape_from_attrs(attrs, segments, closed));
                    }
                }
            }
            "circle" | "ellipse" => {
                let cx = num_attr(attrs, "cx", 0.0);
                let cy = num_attr(attrs, "cy", 0.0);
                let (rx, ry) = if name == "circle" {
                    let r = num_attr(attrs, "r", 0.0);
                    (r, r)
                } else {
                    (num_attr(attrs, "rx", 0.0), num_attr(attrs, "ry", 0.0))
                };
                if rx > 0.0 && ry > 0.0 {
                    let k = 0.552284749831;
                    let segments = vec![
                        DisplaySegment::MoveTo { x: cx + rx, y: cy },
                        DisplaySegment::CubicTo { x1: cx + rx, y1: cy + ry * k, x2: cx + rx * k, y2: cy + ry, x: cx, y: cy + ry },
                        DisplaySegment::CubicTo { x1: cx - rx * k, y1: cy + ry, x2: cx - rx, y2: cy + ry * k, x: cx - rx, y: cy },
                        DisplaySegment::CubicTo { x1: cx - rx, y1: cy - ry * k, x2: cx - rx * k, y2: cy - ry, x: cx, y: cy - ry },
                        DisplaySegment::CubicTo { x1: cx + rx * k, y1: cy - ry, x2: cx + rx, y2: cy - ry * k, x: cx + rx, y: cy },
                        DisplaySegment::Close,
                    ];
                    shapes.push(shape_from_attrs(attrs, segments, true));
                }
            }
            _ => {}
        }
    }

    if shapes.is_empty() {
        return Err(Error::unsupported("SVG contains no supported shapes"));
    }

    if let Some([vx, vy, vw, vh]) = view_box {
        let shift = Matrix::translate(-vx, -vy);
        for shape in &mut shapes {
            shape.segments = transform_segments(&shape.segments, &shift);
        }
        width = vw;
        height = vh;
    }

    Ok(ParsedSvg { width, height, shapes })
}

fn transform_segments(segments: &[DisplaySegment], matrix: &Matrix) -> Vec<DisplaySegment> {
    segments
        .iter()
        .map(|segment| match *segment {
            DisplaySegment::MoveTo { x, y } => {
                let (x, y) = matrix.apply(x, y);
                DisplaySegment::MoveTo { x, y }
            }
            DisplaySegment::LineTo { x, y } => {
                let (x, y) = matrix.apply(x, y);
                DisplaySegment::LineTo { x, y }
            }
            DisplaySegment::CubicTo { x1, y1, x2, y2, x, y } => {
                let (x1, y1) = matrix.apply(x1, y1);
                let (x2, y2) = matrix.apply(x2, y2);
                let (x, y) = matrix.apply(x, y);
                DisplaySegment::CubicTo { x1, y1, x2, y2, x, y }
            }
            DisplaySegment::Close => DisplaySegment::Close,
        })
        .collect()
}

fn shape_from_attrs(attrs: &str, segments: Vec<DisplaySegment>, closed: bool) -> SvgShape {
    let fill_attr = attr(attrs, "fill").or_else(|| style_prop(attrs, "fill"));
    let stroke_attr = attr(attrs, "stroke").or_else(|| style_prop(attrs, "stroke"));
    let fill_color = match fill_attr.as_deref() {
        Some("none") | Some("transparent") => None,
        Some(value) => parse_color(value),
        None => Some([0.0, 0.0, 0.0]),
    };
    let stroke_color = match stroke_attr.as_deref() {
        Some("none") | Some("transparent") | None => None,
        Some(value) => parse_color(value),
    };
    let line_width = attr(attrs, "stroke-width")
        .or_else(|| style_prop(attrs, "stroke-width"))
        .and_then(|v| parse_numbers(&v).first().copied())
        .unwrap_or(1.0)
        .max(0.1);
    let dash = attr(attrs, "stroke-dasharray")
        .or_else(|| style_prop(attrs, "stroke-dasharray"))
        .map(|v| if v == "none" { Vec::new() } else { parse_numbers(&v) })
        .unwrap_or_default();
    let even_odd = attr(attrs, "fill-rule").or_else(|| style_prop(attrs, "fill-rule")).as_deref() == Some("evenodd");
    SvgShape { segments, stroke_color, fill_color, line_width, dash, even_odd, closed }
}

fn attr(attrs: &str, key: &str) -> Option<String> {
    let mut rest = attrs;
    while !rest.is_empty() {
        rest = rest.trim_start();
        if rest.is_empty() {
            break;
        }
        let name_end = rest.find(|ch: char| ch == '=' || ch.is_whitespace()).unwrap_or(rest.len());
        let name = &rest[..name_end];
        rest = rest[name_end..].trim_start();
        if !rest.starts_with('=') {
            continue;
        }
        rest = rest[1..].trim_start();
        let (value, after) = if let Some(quote) = rest.chars().next().filter(|&ch| ch == '"' || ch == '\'') {
            let inner = &rest[1..];
            let end = inner.find(quote).unwrap_or(inner.len());
            (&inner[..end], if end < inner.len() { &inner[end + 1..] } else { "" })
        } else {
            let end = rest.find(char::is_whitespace).unwrap_or(rest.len());
            (&rest[..end], &rest[end..])
        };
        if name == key {
            return Some(value.trim().to_string());
        }
        rest = after;
    }
    None
}

fn style_prop(attrs: &str, key: &str) -> Option<String> {
    let style = attr(attrs, "style")?;
    for part in style.split(';') {
        if let Some((name, value)) = part.split_once(':')
            && name.trim() == key
        {
            return Some(value.trim().to_string());
        }
    }
    None
}

fn num_attr(attrs: &str, key: &str, default: f64) -> f64 {
    attr(attrs, key).and_then(|v| parse_numbers(&v).first().copied()).unwrap_or(default)
}

fn parse_color(raw: &str) -> Option<[f64; 3]> {
    let raw = raw.trim().to_ascii_lowercase();
    if let Some(hex) = raw.strip_prefix('#') {
        if hex.len() == 3 {
            let chars: Vec<char> = hex.chars().collect();
            let r = u8::from_str_radix(&format!("{}{}", chars[0], chars[0]), 16).ok()? as f64 / 255.0;
            let g = u8::from_str_radix(&format!("{}{}", chars[1], chars[1]), 16).ok()? as f64 / 255.0;
            let b = u8::from_str_radix(&format!("{}{}", chars[2], chars[2]), 16).ok()? as f64 / 255.0;
            return Some([r, g, b]);
        }
        if hex.len() == 6 {
            let r = u8::from_str_radix(&hex[0..2], 16).ok()? as f64 / 255.0;
            let g = u8::from_str_radix(&hex[2..4], 16).ok()? as f64 / 255.0;
            let b = u8::from_str_radix(&hex[4..6], 16).ok()? as f64 / 255.0;
            return Some([r, g, b]);
        }
    }
    if let Some(inner) = raw.strip_prefix("rgb(").and_then(|s| s.strip_suffix(')')) {
        let nums = parse_numbers(inner);
        if let [r, g, b] = nums[..] {
            return Some([(r / 255.0).clamp(0.0, 1.0), (g / 255.0).clamp(0.0, 1.0), (b / 255.0).clamp(0.0, 1.0)]);
        }
    }
    match raw.as_str() {
        "black" => Some([0.0, 0.0, 0.0]),
        "white" => Some([1.0, 1.0, 1.0]),
        "red" => Some([1.0, 0.0, 0.0]),
        "green" => Some([0.0, 0.5, 0.0]),
        "blue" => Some([0.0, 0.0, 1.0]),
        "gray" | "grey" => Some([0.5, 0.5, 0.5]),
        "yellow" => Some([1.0, 1.0, 0.0]),
        "orange" => Some([1.0, 0.65, 0.0]),
        "purple" => Some([0.5, 0.0, 0.5]),
        _ => None,
    }
}

fn hex_color(rgb: [f64; 3]) -> String {
    let [r, g, b] = rgb.map(|c| (c.clamp(0.0, 1.0) * 255.0).round() as u8);
    format!("#{r:02x}{g:02x}{b:02x}")
}

fn parse_numbers(input: &str) -> Vec<f64> {
    let mut out = Vec::new();
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        while i < bytes.len() && (bytes[i].is_ascii_whitespace() || bytes[i] == b',') {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let start = i;
        if bytes[i] == b'+' || bytes[i] == b'-' {
            i += 1;
        }
        let mut saw_dot = false;
        while i < bytes.len() && (bytes[i].is_ascii_digit() || (bytes[i] == b'.' && !saw_dot)) {
            if bytes[i] == b'.' {
                saw_dot = true;
            }
            i += 1;
        }
        if i < bytes.len() && (bytes[i] == b'e' || bytes[i] == b'E') {
            let exp_start = i;
            i += 1;
            if i < bytes.len() && (bytes[i] == b'+' || bytes[i] == b'-') {
                i += 1;
            }
            let digits_start = i;
            while i < bytes.len() && bytes[i].is_ascii_digit() {
                i += 1;
            }
            if i == digits_start {
                i = exp_start;
            }
        }
        if i > start {
            if let Ok(num) = input[start..i].parse::<f64>() {
                out.push(num);
            }
        } else {
            i += 1;
        }
    }
    out
}

fn parse_path_d(d: &str) -> (Vec<DisplaySegment>, bool) {
    let mut segments = Vec::new();
    let mut closed = false;
    let bytes = d.as_bytes();
    let mut i = 0;
    let mut cmd = b' ';
    let mut current = (0.0, 0.0);
    let mut start_pt = (0.0, 0.0);

    let skip_sep = |pos: &mut usize| {
        while *pos < bytes.len() && (bytes[*pos].is_ascii_whitespace() || bytes[*pos] == b',') {
            *pos += 1;
        }
    };
    let read_num = |pos: &mut usize| -> Option<f64> {
        skip_sep(pos);
        if *pos >= bytes.len() {
            return None;
        }
        let start = *pos;
        if bytes[*pos] == b'+' || bytes[*pos] == b'-' {
            *pos += 1;
        }
        let mut saw_dot = false;
        while *pos < bytes.len() && (bytes[*pos].is_ascii_digit() || (bytes[*pos] == b'.' && !saw_dot)) {
            if bytes[*pos] == b'.' {
                saw_dot = true;
            }
            *pos += 1;
        }
        if *pos < bytes.len() && (bytes[*pos] == b'e' || bytes[*pos] == b'E') {
            let exp_start = *pos;
            *pos += 1;
            if *pos < bytes.len() && (bytes[*pos] == b'+' || bytes[*pos] == b'-') {
                *pos += 1;
            }
            let digits = *pos;
            while *pos < bytes.len() && bytes[*pos].is_ascii_digit() {
                *pos += 1;
            }
            if *pos == digits {
                *pos = exp_start;
            }
        }
        if *pos > start { d[start..*pos].parse::<f64>().ok() } else { None }
    };

    while i < bytes.len() {
        skip_sep(&mut i);
        if i >= bytes.len() {
            break;
        }
        if bytes[i].is_ascii_alphabetic() {
            cmd = bytes[i];
            i += 1;
        }
        match cmd {
            b'M' | b'm' => {
                let Some(x) = read_num(&mut i) else { break };
                let Some(y) = read_num(&mut i) else { break };
                let (nx, ny) = if cmd == b'm' { (current.0 + x, current.1 + y) } else { (x, y) };
                segments.push(DisplaySegment::MoveTo { x: nx, y: ny });
                current = (nx, ny);
                start_pt = current;
                cmd = if cmd == b'm' { b'l' } else { b'L' };
            }
            b'L' | b'l' => {
                let Some(x) = read_num(&mut i) else { break };
                let Some(y) = read_num(&mut i) else { break };
                let (nx, ny) = if cmd == b'l' { (current.0 + x, current.1 + y) } else { (x, y) };
                segments.push(DisplaySegment::LineTo { x: nx, y: ny });
                current = (nx, ny);
            }
            b'H' | b'h' => {
                let Some(x) = read_num(&mut i) else { break };
                let nx = if cmd == b'h' { current.0 + x } else { x };
                segments.push(DisplaySegment::LineTo { x: nx, y: current.1 });
                current.0 = nx;
            }
            b'V' | b'v' => {
                let Some(y) = read_num(&mut i) else { break };
                let ny = if cmd == b'v' { current.1 + y } else { y };
                segments.push(DisplaySegment::LineTo { x: current.0, y: ny });
                current.1 = ny;
            }
            b'C' | b'c' => {
                let (Some(x1), Some(y1), Some(x2), Some(y2), Some(x), Some(y)) = (
                    read_num(&mut i),
                    read_num(&mut i),
                    read_num(&mut i),
                    read_num(&mut i),
                    read_num(&mut i),
                    read_num(&mut i),
                ) else {
                    break;
                };
                let (ox, oy) = if cmd == b'c' { current } else { (0.0, 0.0) };
                segments.push(DisplaySegment::CubicTo {
                    x1: ox + x1,
                    y1: oy + y1,
                    x2: ox + x2,
                    y2: oy + y2,
                    x: ox + x,
                    y: oy + y,
                });
                current = (ox + x, oy + y);
            }
            b'Q' | b'q' => {
                let (Some(qx), Some(qy), Some(x), Some(y)) =
                    (read_num(&mut i), read_num(&mut i), read_num(&mut i), read_num(&mut i))
                else {
                    break;
                };
                let (ox, oy) = if cmd == b'q' { current } else { (0.0, 0.0) };
                let (qx, qy, ex, ey) = (ox + qx, oy + qy, ox + x, oy + y);
                let (x1, y1) = (current.0 + 2.0 / 3.0 * (qx - current.0), current.1 + 2.0 / 3.0 * (qy - current.1));
                let (x2, y2) = (ex + 2.0 / 3.0 * (qx - ex), ey + 2.0 / 3.0 * (qy - ey));
                segments.push(DisplaySegment::CubicTo { x1, y1, x2, y2, x: ex, y: ey });
                current = (ex, ey);
            }
            b'Z' | b'z' => {
                segments.push(DisplaySegment::Close);
                closed = true;
                current = start_pt;
                cmd = b' ';
            }
            _ => {
                i += 1;
            }
        }
    }
    (segments, closed)
}
