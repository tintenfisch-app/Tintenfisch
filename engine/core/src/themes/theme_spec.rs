use crate::fonts::{FallbackFace, FallbackFamily};
use crate::pages::PageId;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Default)]
pub enum ThemeRole {
    Cover,
    Divider,
    #[default]
    Content,
    Closing,
}

impl ThemeRole {
    pub fn as_str(self) -> &'static str {
        match self {
            ThemeRole::Cover => "cover",
            ThemeRole::Divider => "divider",
            ThemeRole::Content => "content",
            ThemeRole::Closing => "closing",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "cover" => Some(ThemeRole::Cover),
            "divider" => Some(ThemeRole::Divider),
            "content" => Some(ThemeRole::Content),
            "closing" => Some(ThemeRole::Closing),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Default)]
pub enum ThemeBlend {
    #[default]
    Behind,
    Multiply,
}

impl ThemeBlend {
    pub fn as_str(self) -> &'static str {
        match self {
            ThemeBlend::Behind => "behind",
            ThemeBlend::Multiply => "multiply",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "behind" => Some(ThemeBlend::Behind),
            "multiply" => Some(ThemeBlend::Multiply),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Default)]
pub enum BackgroundFit {
    #[default]
    Cover,
    Contain,
    Stretch,
}

impl BackgroundFit {
    pub fn as_str(self) -> &'static str {
        match self {
            BackgroundFit::Cover => "cover",
            BackgroundFit::Contain => "contain",
            BackgroundFit::Stretch => "stretch",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "cover" => Some(BackgroundFit::Cover),
            "contain" => Some(BackgroundFit::Contain),
            "stretch" => Some(BackgroundFit::Stretch),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ThemeMargins {
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
    pub left: f64,
}

impl Default for ThemeMargins {
    fn default() -> Self {
        Self { top: 72.0, right: 54.0, bottom: 72.0, left: 54.0 }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct ThemePalette {
    pub primary: [f64; 3],
    pub secondary: [f64; 3],
    pub accent: [f64; 3],
    pub dark: [f64; 3],
    pub surface: [f64; 3],
    pub ink: [f64; 3],
    pub muted: [f64; 3],
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ThemeFontSpec {
    pub family: String,
    pub bold: bool,
    pub italic: bool,
}

impl ThemeFontSpec {
    pub fn to_fallback_face(&self) -> FallbackFace {
        let family = match self.family.as_str() {
            "serif" => FallbackFamily::Serif,
            "mono" => FallbackFamily::Mono,
            _ => FallbackFamily::Sans,
        };
        FallbackFace { family, bold: self.bold, italic: self.italic }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ThemeFonts {
    pub heading: ThemeFontSpec,
    pub body: ThemeFontSpec,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ThemeVariant {
    pub id: String,
    pub name: String,
    pub palette: ThemePalette,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ThemeDefinition {
    pub id: String,
    pub name: String,
    pub description: String,
    pub default_variant: String,
    pub has_texture: bool,
    pub margins: ThemeMargins,
    pub cover_margins: ThemeMargins,
    pub fonts: ThemeFonts,
    pub variants: Vec<ThemeVariant>,
}

impl ThemeDefinition {
    pub fn margins_for(&self, role: ThemeRole) -> ThemeMargins {
        match role {
            ThemeRole::Cover | ThemeRole::Divider | ThemeRole::Closing => self.cover_margins,
            ThemeRole::Content => self.margins,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct ThemeConfig {
    pub theme_id: String,
    pub variant_id: String,
    pub palette: ThemePalette,
    pub fonts: ThemeFonts,
    pub margins: ThemeMargins,
    pub opacity: f64,
    pub blend: ThemeBlend,
    pub texture: bool,
    pub first_page_cover: bool,
    pub is_custom: bool,
    pub custom_name: Option<String>,
    pub fit: Option<BackgroundFit>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct PageThemeOverride {
    pub role: Option<ThemeRole>,
    pub theme_id: Option<String>,
    pub variant_id: Option<String>,
    pub opacity: Option<f64>,
    pub blend: Option<ThemeBlend>,
    pub texture: Option<bool>,
    pub fit: Option<BackgroundFit>,
    pub hidden: bool,
    pub is_custom: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub enum ThemeScope {
    All,
    FirstPageCover,
    Pages(Vec<PageId>),
}

#[derive(Clone, Debug)]
pub struct CustomBackground {
    pub name: String,
    pub bytes: Vec<u8>,
    pub fit: BackgroundFit,
}

#[derive(Clone, Debug)]
pub struct ApplyThemeRequest {
    pub theme_id: String,
    pub variant_id: String,
    pub scope: ThemeScope,
    pub role: Option<ThemeRole>,
    pub opacity: f64,
    pub blend: ThemeBlend,
    pub texture: bool,
    pub remove_white_backdrop: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct PageThemeInfo {
    pub page_id: String,
    pub role: ThemeRole,
    pub effective_theme_id: Option<String>,
    pub effective_variant_id: Option<String>,
    pub opacity: f64,
    pub blend: ThemeBlend,
    pub texture: bool,
    pub fit: BackgroundFit,
    pub is_custom: bool,
    pub hidden: bool,
    pub has_override: bool,
    pub has_theme_layer: bool,
    pub backdrop_kind: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct DocumentThemeState {
    pub default_theme: Option<ThemeConfig>,
    pub pages: Vec<PageThemeInfo>,
}
