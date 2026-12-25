use std::collections::BTreeSet;
use std::rc::Rc;

use crate::content::{ContentStream, Operation};
use crate::error::Result;
use crate::pages::{Page, PageTree};
use crate::store::{ObjectStore, Transaction};
use crate::syntax::{Dict, Name, ObjId, Object, Stream};
use crate::themes::theme_spec::{
    BackgroundFit, PageThemeOverride, ThemeBlend, ThemeConfig, ThemeFontSpec, ThemeFonts,
    ThemeMargins, ThemePalette, ThemeRole,
};

pub const THEME_XOBJECT_NAME: &str = "TftThemeBg";
pub const THEME_GSTATE_NAME: &str = "TftThemeGS";
pub const THEME_MARKER_KEY: &str = "TftThemeBg";
pub const THEME_GUARD_KEY: &str = "TftThemeGuard";
const PIECE_INFO_OWNER: &str = "Tintenfisch";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BackdropKind {
    None,
    WhiteRect,
    FullPageImage,
}

impl BackdropKind {
    pub fn as_str(self) -> &'static str {
        match self {
            BackdropKind::None => "none",
            BackdropKind::WhiteRect => "whiteRect",
            BackdropKind::FullPageImage => "fullPageImage",
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct BackdropDetection {
    pub kind: BackdropKind,
    pub ordinal: Option<usize>,
    pub segment: Option<usize>,
}

fn catalog_id(store: &ObjectStore) -> Option<ObjId> {
    store.trailer().get("Root").and_then(Object::as_reference)
}

pub fn read_document_theme(store: &ObjectStore) -> Result<Option<ThemeConfig>> {
    let Some(root_id) = catalog_id(store) else { return Ok(None) };
    let root = store.object(root_id)?;
    let Some(dict) = root.as_dict() else { return Ok(None) };
    let Some(private) = read_private_dict(store, dict)? else { return Ok(None) };
    Ok(decode_theme_config(&private))
}

pub fn write_document_theme(transaction: &mut Transaction, config: Option<&ThemeConfig>) -> Result<()> {
    let Some(root_id) = catalog_id(transaction.store()) else { return Ok(()) };
    let mut dict = transaction.object(root_id)?.as_dict().cloned().unwrap_or_default();
    let encoded = config.map(encode_theme_config);
    write_private_dict(transaction, &mut dict, encoded)?;
    transaction.put(root_id, Object::Dict(dict))
}

pub fn read_page_theme_override(store: &ObjectStore, page_id: ObjId) -> Result<Option<PageThemeOverride>> {
    let page = store.object(page_id)?;
    let Some(dict) = page.as_dict() else { return Ok(None) };
    let Some(private) = read_private_dict(store, dict)? else { return Ok(None) };
    Ok(decode_page_override(&private))
}

pub fn write_page_theme_override(
    transaction: &mut Transaction,
    page_id: ObjId,
    data: Option<&PageThemeOverride>,
) -> Result<()> {
    let mut dict = transaction.object(page_id)?.as_dict().cloned().unwrap_or_default();
    let encoded = data.map(encode_page_override);
    write_private_dict(transaction, &mut dict, encoded)?;
    transaction.put(page_id, Object::Dict(dict))
}

fn read_private_dict(store: &ObjectStore, owner_dict: &Dict) -> Result<Option<Dict>> {
    let Some(piece_info) = owner_dict.get("PieceInfo") else { return Ok(None) };
    let piece_info = store.resolve(piece_info)?;
    let Some(entry) = piece_info.as_dict().and_then(|d| d.get(PIECE_INFO_OWNER)) else { return Ok(None) };
    let entry = store.resolve(entry)?;
    let Some(private) = entry.as_dict().and_then(|d| d.get("Private")) else { return Ok(None) };
    let private = store.resolve(private)?;
    Ok(private.as_dict().cloned())
}

fn write_private_dict(transaction: &mut Transaction, owner_dict: &mut Dict, value: Option<Dict>) -> Result<()> {
    let mut piece_info = match owner_dict.get("PieceInfo") {
        Some(obj) => transaction.resolve(obj)?.as_dict().cloned().unwrap_or_default(),
        None => Dict::new(),
    };
    match value {
        Some(private) => {
            let entry: Dict = [
                ("LastModified", Object::String(b"D:20260101000000Z".to_vec())),
                ("Private", Object::Dict(private)),
            ]
            .into_iter()
            .map(|(k, v)| (Name::from(k), v))
            .collect();
            piece_info.insert(PIECE_INFO_OWNER, Object::Dict(entry));
            owner_dict.insert("PieceInfo", Object::Dict(piece_info));
        }
        None => {
            piece_info.remove(PIECE_INFO_OWNER);
            if piece_info.is_empty() {
                owner_dict.remove("PieceInfo");
            } else {
                owner_dict.insert("PieceInfo", Object::Dict(piece_info));
            }
        }
    }
    Ok(())
}

fn dict_str(dict: &Dict, key: &str) -> Option<String> {
    dict.get(key)
        .and_then(Object::as_string)
        .and_then(|bytes| String::from_utf8(bytes.to_vec()).ok())
}

fn dict_rgb(dict: &Dict, key: &str) -> Option<[f64; 3]> {
    let arr = dict.get(key)?.as_array()?;
    let [r, g, b] = arr else { return None };
    Some([r.as_number()?, g.as_number()?, b.as_number()?])
}

fn encode_rgb(rgb: [f64; 3]) -> Object {
    Object::Array(rgb.into_iter().map(Object::Real).collect())
}

fn encode_font_spec(spec: &ThemeFontSpec) -> Object {
    let mut d = Dict::new();
    d.insert("Family", Object::String(spec.family.as_bytes().to_vec()));
    d.insert("Bold", Object::Bool(spec.bold));
    d.insert("Italic", Object::Bool(spec.italic));
    Object::Dict(d)
}

fn decode_font_spec(obj: &Object) -> Option<ThemeFontSpec> {
    let d = obj.as_dict()?;
    Some(ThemeFontSpec {
        family: dict_str(d, "Family").unwrap_or_else(|| "sans".into()),
        bold: d.get("Bold").and_then(Object::as_bool).unwrap_or(false),
        italic: d.get("Italic").and_then(Object::as_bool).unwrap_or(false),
    })
}

fn encode_theme_config(cfg: &ThemeConfig) -> Dict {
    let mut pal = Dict::new();
    pal.insert("Primary", encode_rgb(cfg.palette.primary));
    pal.insert("Secondary", encode_rgb(cfg.palette.secondary));
    pal.insert("Accent", encode_rgb(cfg.palette.accent));
    pal.insert("Dark", encode_rgb(cfg.palette.dark));
    pal.insert("Surface", encode_rgb(cfg.palette.surface));
    pal.insert("Ink", encode_rgb(cfg.palette.ink));
    pal.insert("Muted", encode_rgb(cfg.palette.muted));

    let mut fonts = Dict::new();
    fonts.insert("Heading", encode_font_spec(&cfg.fonts.heading));
    fonts.insert("Body", encode_font_spec(&cfg.fonts.body));

    let mut margins = Dict::new();
    margins.insert("Top", Object::Real(cfg.margins.top));
    margins.insert("Right", Object::Real(cfg.margins.right));
    margins.insert("Bottom", Object::Real(cfg.margins.bottom));
    margins.insert("Left", Object::Real(cfg.margins.left));

    let mut d = Dict::new();
    d.insert("ThemeId", Object::String(cfg.theme_id.as_bytes().to_vec()));
    d.insert("VariantId", Object::String(cfg.variant_id.as_bytes().to_vec()));
    d.insert("Palette", Object::Dict(pal));
    d.insert("Fonts", Object::Dict(fonts));
    d.insert("Margins", Object::Dict(margins));
    d.insert("Opacity", Object::Real(cfg.opacity));
    d.insert("Blend", Object::String(cfg.blend.as_str().as_bytes().to_vec()));
    d.insert("Texture", Object::Bool(cfg.texture));
    d.insert("FirstPageCover", Object::Bool(cfg.first_page_cover));
    d.insert("IsCustom", Object::Bool(cfg.is_custom));
    if let Some(name) = &cfg.custom_name {
        d.insert("CustomName", Object::String(name.as_bytes().to_vec()));
    }
    if let Some(fit) = cfg.fit {
        d.insert("Fit", Object::String(fit.as_str().as_bytes().to_vec()));
    }
    d
}

fn decode_theme_config(d: &Dict) -> Option<ThemeConfig> {
    let theme_id = dict_str(d, "ThemeId")?;
    let variant_id = dict_str(d, "VariantId").unwrap_or_default();
    let pal_dict = d.get("Palette").and_then(Object::as_dict)?;
    let palette = ThemePalette {
        primary: dict_rgb(pal_dict, "Primary")?,
        secondary: dict_rgb(pal_dict, "Secondary")?,
        accent: dict_rgb(pal_dict, "Accent").unwrap_or([0.1, 0.4, 0.6]),
        dark: dict_rgb(pal_dict, "Dark").unwrap_or([0.05, 0.1, 0.15]),
        surface: dict_rgb(pal_dict, "Surface").unwrap_or([1.0, 1.0, 1.0]),
        ink: dict_rgb(pal_dict, "Ink").unwrap_or([0.1, 0.12, 0.15]),
        muted: dict_rgb(pal_dict, "Muted").unwrap_or([0.35, 0.4, 0.45]),
    };
    let fonts_dict = d.get("Fonts").and_then(Object::as_dict);
    let fonts = ThemeFonts {
        heading: fonts_dict
            .and_then(|f| f.get("Heading"))
            .and_then(decode_font_spec)
            .unwrap_or(ThemeFontSpec { family: "sans".into(), bold: true, italic: false }),
        body: fonts_dict
            .and_then(|f| f.get("Body"))
            .and_then(decode_font_spec)
            .unwrap_or(ThemeFontSpec { family: "sans".into(), bold: false, italic: false }),
    };
    let margins = d
        .get("Margins")
        .and_then(Object::as_dict)
        .map(|m| ThemeMargins {
            top: m.get("Top").and_then(Object::as_number).unwrap_or(72.0),
            right: m.get("Right").and_then(Object::as_number).unwrap_or(54.0),
            bottom: m.get("Bottom").and_then(Object::as_number).unwrap_or(72.0),
            left: m.get("Left").and_then(Object::as_number).unwrap_or(54.0),
        })
        .unwrap_or_default();
    Some(ThemeConfig {
        theme_id,
        variant_id,
        palette,
        fonts,
        margins,
        opacity: d.get("Opacity").and_then(Object::as_number).unwrap_or(1.0).clamp(0.05, 1.0),
        blend: dict_str(d, "Blend").and_then(|s| ThemeBlend::parse(&s)).unwrap_or(ThemeBlend::Behind),
        texture: d.get("Texture").and_then(Object::as_bool).unwrap_or(false),
        first_page_cover: d.get("FirstPageCover").and_then(Object::as_bool).unwrap_or(false),
        is_custom: d.get("IsCustom").and_then(Object::as_bool).unwrap_or(false),
        custom_name: dict_str(d, "CustomName"),
        fit: dict_str(d, "Fit").and_then(|s| BackgroundFit::parse(&s)),
    })
}

fn encode_page_override(ov: &PageThemeOverride) -> Dict {
    let mut d = Dict::new();
    if let Some(role) = ov.role {
        d.insert("Role", Object::String(role.as_str().as_bytes().to_vec()));
    }
    if let Some(theme_id) = &ov.theme_id {
        d.insert("ThemeId", Object::String(theme_id.as_bytes().to_vec()));
    }
    if let Some(variant_id) = &ov.variant_id {
        d.insert("VariantId", Object::String(variant_id.as_bytes().to_vec()));
    }
    if let Some(opacity) = ov.opacity {
        d.insert("Opacity", Object::Real(opacity));
    }
    if let Some(blend) = ov.blend {
        d.insert("Blend", Object::String(blend.as_str().as_bytes().to_vec()));
    }
    if let Some(texture) = ov.texture {
        d.insert("Texture", Object::Bool(texture));
    }
    if let Some(fit) = ov.fit {
        d.insert("Fit", Object::String(fit.as_str().as_bytes().to_vec()));
    }
    d.insert("Hidden", Object::Bool(ov.hidden));
    d.insert("IsCustom", Object::Bool(ov.is_custom));
    d
}

fn decode_page_override(d: &Dict) -> Option<PageThemeOverride> {
    Some(PageThemeOverride {
        role: dict_str(d, "Role").and_then(|s| ThemeRole::parse(&s)),
        theme_id: dict_str(d, "ThemeId"),
        variant_id: dict_str(d, "VariantId"),
        opacity: d.get("Opacity").and_then(Object::as_number),
        blend: dict_str(d, "Blend").and_then(|s| ThemeBlend::parse(&s)),
        texture: d.get("Texture").and_then(Object::as_bool),
        fit: dict_str(d, "Fit").and_then(|s| BackgroundFit::parse(&s)),
        hidden: d.get("Hidden").and_then(Object::as_bool).unwrap_or(false),
        is_custom: d.get("IsCustom").and_then(Object::as_bool).unwrap_or(false),
    })
}

pub fn page_has_theme_layer(store: &ObjectStore, page: &Page) -> bool {
    let Some(xobjects) = page.resources.get("XObject") else { return false };
    let Ok(xobjects) = store.resolve(xobjects) else { return false };
    let Some(xobjects) = xobjects.as_dict() else { return false };
    xobjects.get(THEME_XOBJECT_NAME).is_some()
}

pub fn apply_form_to_page(
    transaction: &mut Transaction,
    page: &Page,
    form_id: ObjId,
    opacity: f64,
    blend: ThemeBlend,
) -> Result<()> {
    let mut page_dict = transaction.object(page.id.0)?.as_dict().cloned().unwrap_or_default();
    let mut resources = page.resources.clone();

    let mut contents = strip_theme_streams(transaction, &page_dict)?;

    let mut xobjects = match resources.get("XObject") {
        Some(obj) => transaction.resolve(obj)?.as_dict().cloned().unwrap_or_default(),
        None => Dict::new(),
    };
    xobjects.insert(THEME_XOBJECT_NAME, Object::Ref(form_id));
    resources.insert("XObject", Object::Dict(xobjects));

    let mut gstates = match resources.get("ExtGState") {
        Some(obj) => transaction.resolve(obj)?.as_dict().cloned().unwrap_or_default(),
        None => Dict::new(),
    };
    let clamped_alpha = opacity.clamp(0.05, 1.0);
    let blend_name = match blend {
        ThemeBlend::Behind => "Normal",
        ThemeBlend::Multiply => "Multiply",
    };
    let gs_dict: Dict = [
        ("Type", Object::Name(Name::from("ExtGState"))),
        ("ca", Object::Real(clamped_alpha)),
        ("CA", Object::Real(clamped_alpha)),
        ("BM", Object::Name(Name::from(blend_name))),
    ]
    .into_iter()
    .map(|(k, v)| (Name::from(k), v))
    .collect();
    gstates.insert(THEME_GSTATE_NAME, Object::Dict(gs_dict));
    resources.insert("ExtGState", Object::Dict(gstates));

    let draw_bytes = format!("q\n/{THEME_GSTATE_NAME} gs\n/{THEME_XOBJECT_NAME} Do\nQ\n").into_bytes();
    let theme_stream = marker_stream(THEME_MARKER_KEY, draw_bytes);
    let theme_stream_id = transaction.allocate(theme_stream);

    match blend {
        ThemeBlend::Behind => {
            contents.insert(0, theme_stream_id);
        }
        ThemeBlend::Multiply => {
            if !contents.is_empty() && page_leaves_state_changed(transaction.store(), page)? {
                let open_guard = transaction.allocate(marker_stream(THEME_GUARD_KEY, b"q\n".to_vec()));
                let close_guard = transaction.allocate(marker_stream(THEME_GUARD_KEY, b"Q\n".to_vec()));
                contents.insert(0, open_guard);
                contents.push(close_guard);
            }
            contents.push(theme_stream_id);
        }
    }

    page_dict.insert("Resources", Object::Dict(resources));
    write_contents_array(&mut page_dict, &contents);
    transaction.put(page.id.0, Object::Dict(page_dict))
}

pub fn remove_theme_from_page(transaction: &mut Transaction, page: &Page) -> Result<()> {
    let mut page_dict = transaction.object(page.id.0)?.as_dict().cloned().unwrap_or_default();
    let contents = strip_theme_streams(transaction, &page_dict)?;

    let mut resources = page.resources.clone();
    if let Some(xobjects_obj) = resources.get("XObject").cloned() {
        let mut xobjects = transaction.resolve(&xobjects_obj)?.as_dict().cloned().unwrap_or_default();
        xobjects.remove(THEME_XOBJECT_NAME);
        if xobjects.is_empty() {
            resources.remove("XObject");
        } else {
            resources.insert("XObject", Object::Dict(xobjects));
        }
    }
    if let Some(gs_obj) = resources.get("ExtGState").cloned() {
        let mut gstates = transaction.resolve(&gs_obj)?.as_dict().cloned().unwrap_or_default();
        gstates.remove(THEME_GSTATE_NAME);
        if gstates.is_empty() {
            resources.remove("ExtGState");
        } else {
            resources.insert("ExtGState", Object::Dict(gstates));
        }
    }

    page_dict.insert("Resources", Object::Dict(resources));
    write_contents_array(&mut page_dict, &contents);
    transaction.put(page.id.0, Object::Dict(page_dict))
}

fn strip_theme_streams(transaction: &Transaction, page_dict: &Dict) -> Result<Vec<ObjId>> {
    let raw_ids = page_content_ids(transaction, page_dict)?;
    let mut kept = Vec::with_capacity(raw_ids.len());
    for id in raw_ids {
        let obj = transaction.object(id)?;
        let is_theme = obj
            .as_stream()
            .is_some_and(|s| s.dict.get(THEME_MARKER_KEY).is_some() || s.dict.get(THEME_GUARD_KEY).is_some());
        if !is_theme {
            kept.push(id);
        }
    }
    Ok(kept)
}

fn page_content_ids(transaction: &Transaction, page_dict: &Dict) -> Result<Vec<ObjId>> {
    Ok(match page_dict.get("Contents") {
        Some(Object::Ref(id)) => match &*transaction.object(*id)? {
            Object::Array(items) => items.iter().filter_map(Object::as_reference).collect(),
            _ => vec![*id],
        },
        Some(Object::Array(items)) => items.iter().filter_map(Object::as_reference).collect(),
        _ => Vec::new(),
    })
}

fn write_contents_array(page_dict: &mut Dict, contents: &[ObjId]) {
    match contents {
        [] => {
            page_dict.remove("Contents");
        }
        [single] => {
            page_dict.insert("Contents", Object::Ref(*single));
        }
        several => {
            page_dict.insert("Contents", Object::Array(several.iter().map(|id| Object::Ref(*id)).collect()));
        }
    }
}

fn marker_stream(key: &str, data: Vec<u8>) -> Object {
    let mut dict = Dict::new();
    dict.insert(key, Object::Bool(true));
    Object::Stream(Stream { dict, raw: Rc::from(data) })
}

fn page_leaves_state_changed(store: &ObjectStore, page: &Page) -> Result<bool> {
    let content = ContentStream::load(store, page)?;
    let mut depth = 0i64;
    for op in &content.operations {
        match op.operator.as_str() {
            "q" => depth += 1,
            "Q" => depth -= 1,
            "cm" | "W" | "W*" if depth <= 0 => return Ok(true),
            _ => {}
        }
    }
    Ok(depth != 0)
}

pub fn detect_page_backdrop(store: &ObjectStore, page: &Page) -> Result<BackdropDetection> {
    let content = ContentStream::load(store, page)?;
    let (pw, ph) = (page.visible_box().width().max(1.0), page.visible_box().height().max(1.0));
    let mut fill_is_white = false;
    let mut last_rect: Option<(usize, f64, f64, f64, f64)> = None;
    let mut current_matrix = crate::geometry::Matrix::IDENTITY;
    let mut stack = Vec::new();
    let mut seen_non_backdrop_ops = 0usize;

    for op in &content.operations {
        let segment = &content.segments[op.segment];
        if let Ok(obj) = store.object(segment.stream)
            && obj
                .as_stream()
                .is_some_and(|s| s.dict.get(THEME_MARKER_KEY).is_some() || s.dict.get(THEME_GUARD_KEY).is_some())
        {
            continue;
        }

        let nums: Vec<f64> = op.operands.iter().filter_map(Object::as_number).collect();
        match op.operator.as_str() {
            "q" => stack.push((current_matrix, fill_is_white)),
            "Q" => {
                if let Some((m, w)) = stack.pop() {
                    current_matrix = m;
                    fill_is_white = w;
                }
            }
            "cm" => {
                if let Some(step) = crate::geometry::Matrix::from_numbers(&nums) {
                    current_matrix = step.then(&current_matrix);
                }
            }
            "g" => fill_is_white = nums.first().is_some_and(|v| *v >= 0.98),
            "rg" => {
                fill_is_white = matches!(nums[..], [r, g, b] if r >= 0.98 && g >= 0.98 && b >= 0.98);
            }
            "k" => {
                fill_is_white =
                    matches!(nums[..], [c, m, y, k] if c <= 0.02 && m <= 0.02 && y <= 0.02 && k <= 0.02);
            }
            "re" => {
                if let [x, y, w, h] = nums[..] {
                    last_rect = Some((op.ordinal, x, y, w, h));
                }
            }
            "f" | "F" | "f*" => {
                if let Some((rect_ord, x, y, w, h)) = last_rect.take() {
                    let (p0x, p0y) = current_matrix.apply(x, y);
                    let (p1x, p1y) = current_matrix.apply(x + w, y + h);
                    let covered_w = (p1x - p0x).abs();
                    let covered_h = (p1y - p0y).abs();
                    if fill_is_white && covered_w >= pw * 0.92 && covered_h >= ph * 0.92 && seen_non_backdrop_ops <= 2 {
                        return Ok(BackdropDetection {
                            kind: BackdropKind::WhiteRect,
                            ordinal: Some(rect_ord),
                            segment: Some(op.segment),
                        });
                    }
                }
                seen_non_backdrop_ops += 1;
            }
            "Do" => {
                if let Some(name) = op.operands.first().and_then(Object::as_name)
                    && !name.is(THEME_XOBJECT_NAME)
                    && let Some(xobjects) = page.resources.get("XObject")
                    && let Ok(resolved) = store.resolve(xobjects)
                    && let Some(id) = resolved.as_dict().and_then(|d| d.get_name(name)).and_then(Object::as_reference)
                    && let Ok(obj) = store.object(id)
                    && obj.as_stream().is_some_and(|s| s.dict.name("Subtype").is_some_and(|st| st.is("Image")))
                {
                    let (p0x, p0y) = current_matrix.apply(0.0, 0.0);
                    let (p1x, p1y) = current_matrix.apply(1.0, 1.0);
                    if (p1x - p0x).abs() >= pw * 0.85 && (p1y - p0y).abs() >= ph * 0.85 && seen_non_backdrop_ops <= 2 {
                        return Ok(BackdropDetection {
                            kind: BackdropKind::FullPageImage,
                            ordinal: Some(op.ordinal),
                            segment: Some(op.segment),
                        });
                    }
                }
                seen_non_backdrop_ops += 1;
            }
            "Tj" | "TJ" | "'" | "\"" | "S" | "s" | "B" | "B*" | "b" | "b*" | "BI" => {
                seen_non_backdrop_ops += 1;
                if seen_non_backdrop_ops > 2 {
                    break;
                }
            }
            _ => {}
        }
    }

    Ok(BackdropDetection { kind: BackdropKind::None, ordinal: None, segment: None })
}

pub fn strip_white_backdrop_from_page(transaction: &mut Transaction, page: &Page) -> Result<bool> {
    let detection = detect_page_backdrop(transaction.store(), page)?;
    if detection.kind != BackdropKind::WhiteRect {
        return Ok(false);
    }
    let Some(rect_ordinal) = detection.ordinal else { return Ok(false) };

    let content = ContentStream::load(transaction.store(), page)?;
    let rect_pos = content.operations.iter().position(|op| op.ordinal == rect_ordinal);
    let Some(rect_pos) = rect_pos else { return Ok(false) };
    let rect_op = &content.operations[rect_pos];
    let fill_op: Option<&Operation> = content
        .operations
        .get(rect_pos + 1)
        .filter(|op| op.segment == rect_op.segment && matches!(op.operator.as_str(), "f" | "F" | "f*"));
    let Some(fill_op) = fill_op else { return Ok(false) };

    let source = &content.segments[rect_op.segment];
    let mut data = source.data.clone();
    let start = rect_op.span.start.min(fill_op.span.start);
    let end = rect_op.span.end.max(fill_op.span.end).min(data.len());
    for byte in &mut data[start..end] {
        *byte = b' ';
    }

    let original = transaction.object(source.stream)?;
    let mut dict = original.as_dict().cloned().unwrap_or_default();
    for key in ["Filter", "DecodeParms", "Length", "DL"] {
        dict.remove(key);
    }
    let new_stream = Object::Stream(Stream { dict, raw: Rc::from(data) });

    let shared = streams_used_elsewhere(transaction.store(), page.id.0)?;
    if shared.contains(&source.stream) {
        let copy = transaction.allocate(new_stream);
        let mut page_dict = transaction.object(page.id.0)?.as_dict().cloned().unwrap_or_default();
        let mut contents = page_content_ids(transaction, &page_dict)?;
        for id in &mut contents {
            if *id == source.stream {
                *id = copy;
            }
        }
        write_contents_array(&mut page_dict, &contents);
        transaction.put(page.id.0, Object::Dict(page_dict))?;
    } else {
        transaction.put(source.stream, new_stream)?;
    }

    Ok(true)
}

fn streams_used_elsewhere(store: &ObjectStore, page_id: ObjId) -> Result<BTreeSet<ObjId>> {
    let mut used = BTreeSet::new();
    for other in PageTree::new(store).pages()?.iter().filter(|other| other.id.0 != page_id) {
        used.extend(other.contents.iter().copied());
    }
    Ok(used)
}
