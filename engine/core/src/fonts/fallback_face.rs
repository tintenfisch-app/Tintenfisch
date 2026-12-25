#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum FallbackFamily {
    Sans,
    Serif,
    Mono,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct FallbackFace {
    pub family: FallbackFamily,
    pub bold: bool,
    pub italic: bool,
}

const FIXED_PITCH: u32 = 1;
const SERIF: u32 = 1 << 1;
const ITALIC: u32 = 1 << 6;
const FORCE_BOLD: u32 = 1 << 18;

impl FallbackFace {
    pub const ALL: [FallbackFace; 12] = {
        let families = [FallbackFamily::Sans, FallbackFamily::Serif, FallbackFamily::Mono];
        let mut faces = [FallbackFace { family: FallbackFamily::Sans, bold: false, italic: false }; 12];
        let mut index = 0;
        while index < 12 {
            faces[index] = FallbackFace { family: families[index / 4], bold: index % 4 >= 2, italic: index % 2 == 1 };
            index += 1;
        }
        faces
    };

    pub fn for_font(base_font: &str, flags: u32) -> FallbackFace {
        Self::for_font_metrics(base_font, flags, None, None, None)
    }

    pub fn for_font_metrics(
        base_font: &str,
        flags: u32,
        weight: Option<u16>,
        stem_v: Option<f64>,
        italic_angle: Option<f64>,
    ) -> FallbackFace {
        Self::for_font_detected(base_font, flags, weight, stem_v, italic_angle, None)
    }

    pub fn for_font_detected(
        base_font: &str,
        flags: u32,
        weight: Option<u16>,
        stem_v: Option<f64>,
        italic_angle: Option<f64>,
        detected_family: Option<FallbackFamily>,
    ) -> FallbackFace {
        let name = base_font.split_once('+').map_or(base_font, |(_, rest)| rest).to_ascii_lowercase();
        let has = |words: &[&str]| words.iter().any(|word| name.contains(word));
        let bold_suffix = ["-bd", "_bd", "-sb", "_sb", "-hv", "_hv", "-blk", "_blk", "-eb", "_eb"]
            .iter()
            .any(|suffix| name.ends_with(suffix));
        let family = if has(&["courier", "mono", "consol", "menlo"]) || flags & FIXED_PITCH != 0 {
            FallbackFamily::Mono
        } else if has(&[
            "times", "serif", "georgia", "garamond", "roman", "cambria", "minion", "book", "didot", "bodoni",
            "baskerville", "caslon", "palatino", "playfair", "cormorant", "cinzel", "merriweather", "lora",
            "crimson",
        ]) && !has(&["sans"])
        {
            FallbackFamily::Serif
        } else if has(&["arial", "helvetica", "sans", "verdana", "calibri", "segoe"]) {
            FallbackFamily::Sans
        } else if flags & SERIF != 0 {
            FallbackFamily::Serif
        } else {
            detected_family.unwrap_or(FallbackFamily::Sans)
        };
        FallbackFace {
            family,
            bold: has(&["bold", "black", "heavy", "semibold", "demi", "extrabold", "ultrabold"])
                || bold_suffix
                || flags & FORCE_BOLD != 0
                || weight.is_some_and(|w| w >= 600)
                || stem_v.is_some_and(|v| v >= 130.0),
            italic: has(&["italic", "oblique"])
                || flags & ITALIC != 0
                || italic_angle.is_some_and(|angle| angle.abs() >= 1.0),
        }
    }

    pub fn file_name(&self) -> String {
        let family = match self.family {
            FallbackFamily::Sans => "Sans",
            FallbackFamily::Serif => "Serif",
            FallbackFamily::Mono => "Mono",
        };
        let style = match (self.bold, self.italic) {
            (false, false) => "Regular",
            (true, false) => "Bold",
            (false, true) => "Italic",
            (true, true) => "BoldItalic",
        };
        format!("Liberation{family}-{style}.ttf")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_standard_fonts_and_flags_to_faces() {
        let face = |name: &str, flags: u32| FallbackFace::for_font(name, flags).file_name();
        assert_eq!(face("Helvetica-BoldOblique", 0), "LiberationSans-BoldItalic.ttf");
        assert_eq!(face("Times-Roman", 0), "LiberationSerif-Regular.ttf");
        assert_eq!(face("ABCDEF+Courier", 0), "LiberationMono-Regular.ttf");
        assert_eq!(face("Unknown", SERIF | ITALIC), "LiberationSerif-Italic.ttf");
        assert_eq!(face("ArialMT", 0), "LiberationSans-Regular.ttf");
        assert_eq!(
            FallbackFace::for_font_metrics("AXAQTI+FredokaOne-Regular", 4, Some(400), Some(188.0), Some(0.0)).file_name(),
            "LiberationSans-Bold.ttf"
        );
        assert_eq!(
            FallbackFace::for_font_metrics("AWZBPO+TheSeasons-Bd", 4, None, Some(156.0), Some(0.0)).file_name(),
            "LiberationSans-Bold.ttf"
        );
        assert_eq!(
            FallbackFace::for_font_metrics("ABFIWS+RotisSansSerifPro-Regular", 4, Some(400), Some(94.0), Some(0.0)).file_name(),
            "LiberationSans-Regular.ttf"
        );
        assert_eq!(
            FallbackFace::for_font_metrics("CustomFace", 4, Some(400), Some(90.0), Some(-12.0)).file_name(),
            "LiberationSans-Italic.ttf"
        );
        assert_eq!(
            FallbackFace::for_font_detected("CustomFace", 4, Some(700), Some(156.0), Some(0.0), Some(FallbackFamily::Serif)).file_name(),
            "LiberationSerif-Bold.ttf"
        );
        assert_eq!(
            FallbackFace::ALL.iter().map(FallbackFace::file_name).collect::<std::collections::HashSet<_>>().len(),
            12
        );
    }
}
