pub mod theme_pdf;
mod theme_artwork;
mod theme_catalog;
mod theme_spec;

pub use theme_artwork::{build_custom_image_form, build_theme_form};
pub use theme_catalog::{builtin_theme, builtin_themes, resolve_variant};
pub use theme_pdf::{
    BackdropDetection, BackdropKind, THEME_GSTATE_NAME, THEME_MARKER_KEY, THEME_XOBJECT_NAME,
    apply_form_to_page, detect_page_backdrop, read_document_theme, read_page_theme_override,
    remove_theme_from_page, strip_white_backdrop_from_page, write_document_theme,
    write_page_theme_override,
};
pub use theme_spec::{
    ApplyThemeRequest, BackgroundFit, CustomBackground, DocumentThemeState, PageThemeInfo,
    PageThemeOverride, ThemeBlend, ThemeConfig, ThemeDefinition, ThemeFontSpec, ThemeFonts,
    ThemeMargins, ThemePalette, ThemeRole, ThemeScope, ThemeVariant,
};
