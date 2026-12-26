use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use tiny_skia::{Path, PathBuilder};
use ttf_parser::{Face, GlyphId, OutlineBuilder, PlatformId, Tag, cff, name_id};

use crate::fonts::type1_charstring::CharstringInterpreter;
use crate::fonts::type1_program::Type1Program;
use crate::fonts::{FallbackFamily, from_postscript, meaningful, strip_subset_prefix, with_style};

enum Format {
    Sfnt,
    BareCff,
    Type1(Type1Program),
}

pub struct FontProgram {
    data: Rc<[u8]>,
    format: Format,
    outlines: RefCell<HashMap<u16, Option<Rc<Path>>>>,
    cid_glyphs: RefCell<Option<HashMap<u16, u16>>>,
}

impl FontProgram {
    pub fn parse(data: Rc<[u8]>) -> Option<FontProgram> {
        let format = if Face::parse(&data, 0).is_ok() {
            Format::Sfnt
        } else if cff::Table::parse(&data).is_some() {
            Format::BareCff
        } else {
            return None;
        };
        Some(FontProgram { data, format, outlines: RefCell::new(HashMap::new()), cid_glyphs: RefCell::new(None) })
    }

    pub fn parse_type1(data: Rc<[u8]>, length1: usize) -> Option<FontProgram> {
        let program = Type1Program::parse(&data, length1)?;
        if program.charstrings.is_empty() {
            return None;
        }
        Some(FontProgram {
            data,
            format: Format::Type1(program),
            outlines: RefCell::new(HashMap::new()),
            cid_glyphs: RefCell::new(None),
        })
    }

    fn face(&self) -> Option<Face<'_>> {
        Face::parse(&self.data, 0).ok()
    }

    fn cff(&self) -> Option<cff::Table<'_>> {
        cff::Table::parse(&self.data)
    }

    pub fn family_name(&self) -> Option<String> {
        let face = self.face()?;
        let read = |id: u16| {
            face.names()
                .into_iter()
                .filter(|name| name.name_id == id)
                .find_map(|name| name.to_string())
                .filter(|text| meaningful(text).is_some())
        };
        if let Some(family) = read(name_id::TYPOGRAPHIC_FAMILY).or_else(|| read(name_id::FAMILY)) {
            let cleaned = strip_subset_prefix(&family);
            if meaningful(cleaned).is_none() {
                return None;
            }
            if !cleaned.contains(' ') && let Some(readable) = from_postscript(cleaned) {
                let style = read(name_id::TYPOGRAPHIC_SUBFAMILY).or_else(|| read(name_id::SUBFAMILY));
                let has_explicit_style = cleaned.contains('-');
                return Some(if has_explicit_style { readable } else { with_style(&readable, style.as_deref()) });
            }
            let style = read(name_id::TYPOGRAPHIC_SUBFAMILY).or_else(|| read(name_id::SUBFAMILY));
            return Some(with_style(cleaned, style.as_deref()));
        }
        read(name_id::POST_SCRIPT_NAME).and_then(|name| from_postscript(&name)).or_else(|| {
            let unique = read(name_id::UNIQUE_ID)?;
            from_postscript(unique.rsplit(';').next()?)
        })
    }

    pub fn weight(&self) -> Option<u16> {
        self.face()?.tables().os2.map(|os2| os2.weight().to_number())
    }

    pub fn detect_family(&self) -> Option<FallbackFamily> {
        let face = self.face()?;
        if face.is_monospaced() {
            return Some(FallbackFamily::Mono);
        }
        if let Some(os2) = face.raw_face().table(Tag::from_bytes(b"OS/2"))
            && os2.len() >= 42
        {
            let fam_class = i16::from_be_bytes([os2[30], os2[31]]) >> 8;
            let panose_type = os2[32];
            let panose_serif = os2[33];
            let panose_proportion = os2[35];
            if panose_type == 2 && panose_proportion == 9 {
                return Some(FallbackFamily::Mono);
            }
            if panose_type == 2 && (2..=10).contains(&panose_serif) {
                return Some(FallbackFamily::Serif);
            }
            if panose_type == 2 && (11..=13).contains(&panose_serif) {
                return Some(FallbackFamily::Sans);
            }
            match fam_class {
                1..=5 | 7 => return Some(FallbackFamily::Serif),
                8 => return Some(FallbackFamily::Sans),
                _ => {}
            }
        }
        classify_from_outlines(&face)
    }

    pub fn is_bare_cff(&self) -> bool {
        matches!(self.format, Format::BareCff)
    }

    pub fn has_named_glyphs(&self) -> bool {
        matches!(self.format, Format::BareCff | Format::Type1(_))
    }

    pub fn glyph_count(&self) -> u16 {
        match &self.format {
            Format::Sfnt => self.face().map_or(0, |face| face.number_of_glyphs()),
            Format::BareCff => self.cff().map_or(0, |table| table.number_of_glyphs()),
            Format::Type1(program) => program.charstrings.len() as u16,
        }
    }

    pub fn glyph_for_char(&self, character: char) -> Option<u16> {
        let face = self.face()?;
        face.glyph_index(character).map(|glyph| glyph.0)
    }

    pub fn glyph_by_name(&self, name: &str) -> Option<u16> {
        match &self.format {
            Format::Sfnt => self.face()?.glyph_index_by_name(name).map(|glyph| glyph.0),
            Format::BareCff => self.cff()?.glyph_index_by_name(name).map(|glyph| glyph.0),
            Format::Type1(program) => program.glyph(name),
        }
    }

    pub fn glyph_for_symbol(&self, code: u8) -> Option<u16> {
        let face = self.face()?;
        let subtables = face.tables().cmap?.subtables;
        let lookup = |platform: PlatformId, encoding: u16, candidates: &[u32]| {
            subtables
                .into_iter()
                .filter(|table| table.platform_id == platform && table.encoding_id == encoding)
                .find_map(|table| {
                    candidates.iter().find_map(|&candidate| table.glyph_index(candidate)).filter(|glyph| glyph.0 != 0)
                })
        };
        let code = code as u32;
        lookup(PlatformId::Windows, 0, &[code, 0xF000 | code, 0xF100 | code, 0xF200 | code])
            .or_else(|| lookup(PlatformId::Macintosh, 0, &[code]))
            .map(|glyph| glyph.0)
    }

    pub fn has_unicode_cmap(&self) -> bool {
        self.face()
            .and_then(|face| face.tables().cmap)
            .is_some_and(|cmap| cmap.subtables.into_iter().any(|table| table.is_unicode()))
    }

    pub fn glyph_for_mac_code(&self, code: u8) -> Option<u16> {
        let face = self.face()?;
        let subtables = face.tables().cmap?.subtables;
        subtables
            .into_iter()
            .filter(|table| table.platform_id == PlatformId::Macintosh && table.encoding_id == 0)
            .find_map(|table| table.glyph_index(code as u32))
            .map(|glyph| glyph.0)
    }

    pub fn glyph_for_builtin_code(&self, code: u8) -> Option<u16> {
        match &self.format {
            Format::Type1(program) => program.builtin_name(code).and_then(|name| program.glyph(name)),
            _ => self.cff()?.glyph_index(code).map(|glyph| glyph.0).filter(|&glyph| glyph != 0),
        }
    }

    pub fn glyph_for_cid(&self, cid: u16) -> Option<u16> {
        if !self.is_bare_cff() {
            return Some(cid);
        }
        let mut cached = self.cid_glyphs.borrow_mut();
        let map = cached.get_or_insert_with(|| {
            let table = self.cff();
            let mut map = HashMap::new();
            if let Some(table) = table {
                for glyph in 0..table.number_of_glyphs() {
                    match table.glyph_cid(GlyphId(glyph)) {
                        Some(cid) => map.insert(cid, glyph),
                        None => map.insert(glyph, glyph),
                    };
                }
            }
            map
        });
        map.get(&cid).copied()
    }

    pub fn advance(&self, glyph: u16) -> Option<f64> {
        match &self.format {
            Format::Sfnt => {
                let face = self.face()?;
                Some(face.glyph_hor_advance(GlyphId(glyph))? as f64 / face.units_per_em() as f64)
            }
            Format::BareCff => {
                let table = self.cff()?;
                Some(table.glyph_width(GlyphId(glyph))? as f64 * table.matrix().sx as f64)
            }
            Format::Type1(program) => {
                let (_, advance) = CharstringInterpreter::new(program).run(glyph);
                Some(program.matrix.apply(advance, 0.0).0 - program.matrix.e)
            }
        }
    }

    pub fn outline(&self, glyph: u16) -> Option<Rc<Path>> {
        if let Some(cached) = self.outlines.borrow().get(&glyph) {
            return cached.clone();
        }
        let outline = self.trace(glyph).map(Rc::new);
        self.outlines.borrow_mut().insert(glyph, outline.clone());
        outline
    }

    fn trace(&self, glyph: u16) -> Option<Path> {
        match &self.format {
            Format::Sfnt => {
                let face = self.face()?;
                let scale = 1.0 / face.units_per_em() as f32;
                let mut builder = EmOutline::new([scale, 0.0, 0.0, scale, 0.0, 0.0]);
                face.outline_glyph(GlyphId(glyph), &mut builder)?;
                builder.finish()
            }
            Format::BareCff => {
                let table = self.cff()?;
                let matrix = table.matrix();
                let mut builder = EmOutline::new([matrix.sx, matrix.ky, matrix.kx, matrix.sy, matrix.tx, matrix.ty]);
                table.outline(GlyphId(glyph), &mut builder).ok()?;
                builder.finish()
            }
            Format::Type1(program) => {
                let (path, _) = CharstringInterpreter::new(program).run(glyph);
                path?.transform(program.matrix.to_skia())
            }
        }
    }
}

struct EmOutline {
    matrix: [f32; 6],
    builder: PathBuilder,
}

impl EmOutline {
    fn new(matrix: [f32; 6]) -> Self {
        Self { matrix, builder: PathBuilder::new() }
    }

    fn map(&self, x: f32, y: f32) -> (f32, f32) {
        let [a, b, c, d, e, f] = self.matrix;
        (a * x + c * y + e, b * x + d * y + f)
    }

    fn finish(self) -> Option<Path> {
        self.builder.finish()
    }
}

impl OutlineBuilder for EmOutline {
    fn move_to(&mut self, x: f32, y: f32) {
        let (x, y) = self.map(x, y);
        self.builder.move_to(x, y);
    }

    fn line_to(&mut self, x: f32, y: f32) {
        let (x, y) = self.map(x, y);
        self.builder.line_to(x, y);
    }

    fn quad_to(&mut self, x1: f32, y1: f32, x: f32, y: f32) {
        let (x1, y1) = self.map(x1, y1);
        let (x, y) = self.map(x, y);
        self.builder.quad_to(x1, y1, x, y);
    }

    fn curve_to(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, x: f32, y: f32) {
        let (x1, y1) = self.map(x1, y1);
        let (x2, y2) = self.map(x2, y2);
        let (x, y) = self.map(x, y);
        self.builder.cubic_to(x1, y1, x2, y2, x, y);
    }

    fn close(&mut self) {
        self.builder.close();
    }
}

#[derive(Default)]
struct PolyOutline {
    contours: Vec<Vec<(f64, f64)>>,
    current: Vec<(f64, f64)>,
}

impl OutlineBuilder for PolyOutline {
    fn move_to(&mut self, x: f32, y: f32) {
        if !self.current.is_empty() {
            self.contours.push(std::mem::take(&mut self.current));
        }
        self.current.push((x as f64, y as f64));
    }

    fn line_to(&mut self, x: f32, y: f32) {
        self.current.push((x as f64, y as f64));
    }

    fn quad_to(&mut self, x1: f32, y1: f32, x: f32, y: f32) {
        let Some(&(x0, y0)) = self.current.last() else { return };
        let (x1, y1, x2, y2) = (x1 as f64, y1 as f64, x as f64, y as f64);
        for step in 1..=4 {
            let t = step as f64 / 4.0;
            let u = 1.0 - t;
            self.current.push((u * u * x0 + 2.0 * u * t * x1 + t * t * x2, u * u * y0 + 2.0 * u * t * y1 + t * t * y2));
        }
    }

    fn curve_to(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, x: f32, y: f32) {
        let Some(&(x0, y0)) = self.current.last() else { return };
        let (x1, y1, x2, y2, x3, y3) = (x1 as f64, y1 as f64, x2 as f64, y2 as f64, x as f64, y as f64);
        for step in 1..=4 {
            let t = step as f64 / 4.0;
            let u = 1.0 - t;
            let px = u * u * u * x0 + 3.0 * u * u * t * x1 + 3.0 * u * t * t * x2 + t * t * t * x3;
            let py = u * u * u * y0 + 3.0 * u * u * t * y1 + 3.0 * u * t * t * y2 + t * t * t * y3;
            self.current.push((px, py));
        }
    }

    fn close(&mut self) {
        if !self.current.is_empty() {
            self.contours.push(std::mem::take(&mut self.current));
        }
    }
}

fn scan_runs(contours: &[Vec<(f64, f64)>], coord: f64, horizontal: bool) -> Vec<f64> {
    let mut hits = Vec::new();
    for pts in contours {
        let len = pts.len();
        if len < 2 {
            continue;
        }
        for i in 0..len {
            let (ax, ay) = pts[i];
            let (bx, by) = pts[(i + 1) % len];
            let (p1, p2, v1, v2) = if horizontal { (ay, by, ax, bx) } else { (ax, bx, ay, by) };
            if (p1 <= coord && coord < p2) || (p2 <= coord && coord < p1) {
                hits.push(v1 + (coord - p1) * (v2 - v1) / (p2 - p1));
            }
        }
    }
    hits.sort_by(f64::total_cmp);
    hits.chunks_exact(2).map(|pair| pair[1] - pair[0]).filter(|&width| width > 1.0).collect()
}

fn classify_from_outlines(face: &Face<'_>) -> Option<FallbackFamily> {
    let upem = face.units_per_em() as f64;
    if upem <= 0.0 {
        return None;
    }
    let count = face.number_of_glyphs().min(150);
    let mut contrasts = Vec::new();
    let mut flares = Vec::new();
    for id in 0..count {
        let mut poly = PolyOutline::default();
        let Some(bounds) = face.outline_glyph(GlyphId(id), &mut poly) else { continue };
        if !poly.current.is_empty() {
            poly.contours.push(std::mem::take(&mut poly.current));
        }
        let h = (bounds.y_max - bounds.y_min) as f64;
        let w = (bounds.x_max - bounds.x_min) as f64;
        if h < upem * 0.45 || w < upem * 0.15 {
            continue;
        }
        let mid_stems: Vec<f64> = scan_runs(&poly.contours, bounds.y_min as f64 + 0.5 * h, true)
            .into_iter()
            .filter(|&run| run >= upem * 0.015 && run <= upem * 0.28)
            .collect();
        if !mid_stems.is_empty() {
            let mut bars = Vec::new();
            for frac in [0.35, 0.5, 0.65] {
                bars.extend(
                    scan_runs(&poly.contours, bounds.x_min as f64 + frac * w, false)
                        .into_iter()
                        .filter(|&run| run >= upem * 0.008 && run <= upem * 0.28),
                );
            }
            if let Some(min_bar) = bars.into_iter().reduce(f64::min) {
                let mut sorted = mid_stems;
                sorted.sort_by(f64::total_cmp);
                let stem = sorted[sorted.len() / 2];
                if stem > min_bar {
                    contrasts.push(stem / min_bar.max(upem * 0.005));
                }
            }
        }
        let bot = scan_runs(&poly.contours, bounds.y_min as f64 + 0.025 * h, true);
        let up = scan_runs(&poly.contours, bounds.y_min as f64 + 0.18 * h, true);
        if bot.len() == up.len() && !bot.is_empty() {
            let max_ratio = bot
                .iter()
                .zip(up.iter())
                .filter(|&(_, &u)| u > upem * 0.02)
                .map(|(&b, &u)| b / u)
                .reduce(f64::max);
            if let Some(ratio) = max_ratio {
                flares.push(ratio);
            }
        }
    }
    if contrasts.len() < 3 {
        return None;
    }
    contrasts.sort_by(f64::total_cmp);
    let med_contrast = contrasts[contrasts.len() / 2];
    let flare_frac = if flares.is_empty() {
        0.0
    } else {
        flares.iter().filter(|&&ratio| ratio > 1.35).count() as f64 / flares.len() as f64
    };
    if (med_contrast >= 2.2 && flare_frac >= 0.40) || flare_frac >= 0.65 {
        Some(FallbackFamily::Serif)
    } else if contrasts.len() >= 5 && med_contrast <= 1.7 && flare_frac < 0.45 {
        Some(FallbackFamily::Sans)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_serif_sans_and_mono_from_font_programs() {
        let load = |name: &str| {
            let path = format!("{}/../../public/fonts/{name}", env!("CARGO_MANIFEST_DIR"));
            let bytes = std::fs::read(path).unwrap();
            FontProgram::parse(Rc::from(bytes)).unwrap()
        };
        assert_eq!(load("LiberationSerif-Bold.ttf").detect_family(), Some(FallbackFamily::Serif));
        assert_eq!(load("LiberationSans-Bold.ttf").detect_family(), Some(FallbackFamily::Sans));
        assert_eq!(load("LiberationMono-Regular.ttf").detect_family(), Some(FallbackFamily::Mono));

        let serif = load("LiberationSerif-Bold.ttf");
        let serif_face = Face::parse(&serif.data, 0).unwrap();
        assert_eq!(classify_from_outlines(&serif_face), Some(FallbackFamily::Serif));
        let sans = load("LiberationSans-Bold.ttf");
        let sans_face = Face::parse(&sans.data, 0).unwrap();
        assert_eq!(classify_from_outlines(&sans_face), Some(FallbackFamily::Sans));
    }
}
