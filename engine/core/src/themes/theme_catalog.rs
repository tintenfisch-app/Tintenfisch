use crate::themes::theme_spec::{
    ThemeDefinition, ThemeFontSpec, ThemeFonts, ThemeMargins, ThemePalette, ThemeVariant,
};

fn hex(value: &str) -> [f64; 3] {
    let raw = value.trim_start_matches('#');
    let r = u8::from_str_radix(&raw[0..2], 16).unwrap_or(0) as f64 / 255.0;
    let g = u8::from_str_radix(&raw[2..4], 16).unwrap_or(0) as f64 / 255.0;
    let b = u8::from_str_radix(&raw[4..6], 16).unwrap_or(0) as f64 / 255.0;
    [r, g, b]
}

fn variant(
    id: &str,
    name: &str,
    primary: &str,
    secondary: &str,
    accent: &str,
    dark: &str,
    surface: &str,
    ink: &str,
    muted: &str,
) -> ThemeVariant {
    ThemeVariant {
        id: id.into(),
        name: name.into(),
        palette: ThemePalette {
            primary: hex(primary),
            secondary: hex(secondary),
            accent: hex(accent),
            dark: hex(dark),
            surface: hex(surface),
            ink: hex(ink),
            muted: hex(muted),
        },
    }
}

pub fn builtin_themes() -> Vec<ThemeDefinition> {
    vec![
        // 1. Flow Wave — inspired by reference media_1798199918727_b0b400fc.jpg
        ThemeDefinition {
            id: "flow-wave".into(),
            name: "Flow Wave".into(),
            description: "Clean organic top wave with a sweeping double-ribbon corner footer.".into(),
            default_variant: "teal".into(),
            has_texture: false,
            margins: ThemeMargins { top: 88.0, right: 54.0, bottom: 96.0, left: 54.0 },
            cover_margins: ThemeMargins { top: 140.0, right: 64.0, bottom: 150.0, left: 64.0 },
            fonts: ThemeFonts {
                heading: ThemeFontSpec { family: "sans".into(), bold: true, italic: false },
                body: ThemeFontSpec { family: "sans".into(), bold: false, italic: false },
            },
            variants: vec![
                variant("teal", "Teal Tide", "#268ea8", "#48b0c4", "#1b6b80", "#113d49", "#ffffff", "#162b32", "#4f6d75"),
                variant("cobalt", "Cobalt Flow", "#2563eb", "#60a5fa", "#1e40af", "#172554", "#ffffff", "#162038", "#4c5c7a"),
                variant("emerald", "Emerald Curve", "#0f8a65", "#34b88d", "#0a5e45", "#083428", "#ffffff", "#152b24", "#48695e"),
                variant("terracotta", "Terracotta", "#c25a3c", "#e08769", "#8f3b22", "#471e12", "#ffffff", "#2e1c17", "#6e5148"),
                variant("plum", "Slate Plum", "#6b4c8a", "#9c7cb8", "#493161", "#281938", "#ffffff", "#231a2d", "#5e4f6e"),
            ],
        },
        // 2. Tech Corners — inspired by reference media_1798199918674_7aa4deba.avif
        ThemeDefinition {
            id: "tech-corners".into(),
            name: "Tech Corners".into(),
            description: "Crisp angled corner brackets, dual arcs, hairline pill bars, and subtle wave texture.".into(),
            default_variant: "cyan-navy".into(),
            has_texture: true,
            margins: ThemeMargins { top: 68.0, right: 64.0, bottom: 68.0, left: 64.0 },
            cover_margins: ThemeMargins { top: 128.0, right: 76.0, bottom: 128.0, left: 76.0 },
            fonts: ThemeFonts {
                heading: ThemeFontSpec { family: "sans".into(), bold: true, italic: false },
                body: ThemeFontSpec { family: "sans".into(), bold: false, italic: false },
            },
            variants: vec![
                variant("cyan-navy", "Cyan & Navy", "#0098d8", "#0052b4", "#22b8f0", "#0f1c2e", "#ffffff", "#0f1c2e", "#4b5c70"),
                variant("indigo", "Indigo Circuit", "#4f46e5", "#312e81", "#818cf8", "#111329", "#ffffff", "#181b38", "#505477"),
                variant("matrix", "Signal Green", "#10b981", "#047857", "#34d399", "#0c1f1a", "#ffffff", "#112822", "#47695f"),
                variant("amber", "Volt Amber", "#d97706", "#b45309", "#f59e0b", "#1c1917", "#ffffff", "#241f1b", "#64584e"),
                variant("crimson", "Pulse Red", "#dc2626", "#991b1b", "#f87171", "#1d1416", "#ffffff", "#261719", "#694e52"),
            ],
        },
        // 3. Dual-Tone Corporate Wave — inspired by reference media_1798199918684_6be7dcab.avif
        ThemeDefinition {
            id: "corporate-wave".into(),
            name: "Corporate Wave".into(),
            description: "Balanced dual-tone overlapping arcs across the top and bottom borders.".into(),
            default_variant: "ocean".into(),
            has_texture: false,
            margins: ThemeMargins { top: 96.0, right: 54.0, bottom: 96.0, left: 54.0 },
            cover_margins: ThemeMargins { top: 156.0, right: 64.0, bottom: 156.0, left: 64.0 },
            fonts: ThemeFonts {
                heading: ThemeFontSpec { family: "serif".into(), bold: true, italic: false },
                body: ThemeFontSpec { family: "sans".into(), bold: false, italic: false },
            },
            variants: vec![
                variant("ocean", "Deep Ocean", "#03869a", "#042b40", "#0ea5b8", "#021e2e", "#ffffff", "#0d2430", "#48616e"),
                variant("royal", "Royal Slate", "#1d4ed8", "#0f172a", "#3b82f6", "#090f1d", "#ffffff", "#111827", "#4b5563"),
                variant("forest", "Forest Pine", "#15803d", "#0b2e1d", "#22c55e", "#071f13", "#ffffff", "#0f291c", "#476354"),
                variant("burgundy", "Boardroom Wine", "#9f1239", "#2b0c18", "#e11d48", "#1d0710", "#ffffff", "#29121a", "#694954"),
                variant("charcoal", "Graphite Gold", "#b58b2b", "#1f242c", "#d4aa46", "#111419", "#ffffff", "#1a1e24", "#555c66"),
            ],
        },
    ]
}

pub fn builtin_theme(id: &str) -> Option<ThemeDefinition> {
    builtin_themes().into_iter().find(|theme| theme.id == id)
}

pub fn resolve_variant(theme: &ThemeDefinition, variant_id: &str) -> ThemeVariant {
    theme
        .variants
        .iter()
        .find(|v| v.id == variant_id)
        .or_else(|| theme.variants.iter().find(|v| v.id == theme.default_variant))
        .cloned()
        .unwrap_or_else(|| theme.variants[0].clone())
}
