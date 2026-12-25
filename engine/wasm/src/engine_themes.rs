use serde::{Deserialize, Serialize};
use tintenfisch::themes::{
    ApplyThemeRequest, BackgroundFit, CustomBackground, DocumentThemeState, PageThemeInfo,
    ThemeBlend, ThemeConfig, ThemeDefinition, ThemeFontSpec, ThemeFonts, ThemeMargins,
    ThemePalette, ThemeRole, ThemeScope, ThemeVariant, builtin_themes,
};
use wasm_bindgen::prelude::*;

use crate::engine::{Engine, page_id};
use crate::replies::{ChangeReply, PagesChange, fail, reply};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ThemeMarginsWire {
    top: f64,
    right: f64,
    bottom: f64,
    left: f64,
}

impl From<ThemeMargins> for ThemeMarginsWire {
    fn from(m: ThemeMargins) -> Self {
        Self { top: m.top, right: m.right, bottom: m.bottom, left: m.left }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ThemePaletteWire {
    primary: [f64; 3],
    secondary: [f64; 3],
    accent: [f64; 3],
    dark: [f64; 3],
    surface: [f64; 3],
    ink: [f64; 3],
    muted: [f64; 3],
}

impl From<&ThemePalette> for ThemePaletteWire {
    fn from(p: &ThemePalette) -> Self {
        Self {
            primary: p.primary,
            secondary: p.secondary,
            accent: p.accent,
            dark: p.dark,
            surface: p.surface,
            ink: p.ink,
            muted: p.muted,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ThemeFontSpecWire {
    family: String,
    bold: bool,
    italic: bool,
}

impl From<&ThemeFontSpec> for ThemeFontSpecWire {
    fn from(f: &ThemeFontSpec) -> Self {
        Self { family: f.family.clone(), bold: f.bold, italic: f.italic }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ThemeFontsWire {
    heading: ThemeFontSpecWire,
    body: ThemeFontSpecWire,
}

impl From<&ThemeFonts> for ThemeFontsWire {
    fn from(f: &ThemeFonts) -> Self {
        Self { heading: (&f.heading).into(), body: (&f.body).into() }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ThemeVariantWire {
    id: String,
    name: String,
    palette: ThemePaletteWire,
}

impl From<&ThemeVariant> for ThemeVariantWire {
    fn from(v: &ThemeVariant) -> Self {
        Self { id: v.id.clone(), name: v.name.clone(), palette: (&v.palette).into() }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ThemeDefinitionWire {
    id: String,
    name: String,
    description: String,
    default_variant: String,
    has_texture: bool,
    margins: ThemeMarginsWire,
    cover_margins: ThemeMarginsWire,
    fonts: ThemeFontsWire,
    variants: Vec<ThemeVariantWire>,
}

impl From<&ThemeDefinition> for ThemeDefinitionWire {
    fn from(t: &ThemeDefinition) -> Self {
        Self {
            id: t.id.clone(),
            name: t.name.clone(),
            description: t.description.clone(),
            default_variant: t.default_variant.clone(),
            has_texture: t.has_texture,
            margins: t.margins.into(),
            cover_margins: t.cover_margins.into(),
            fonts: (&t.fonts).into(),
            variants: t.variants.iter().map(Into::into).collect(),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ThemeConfigWire {
    theme_id: String,
    variant_id: String,
    palette: ThemePaletteWire,
    fonts: ThemeFontsWire,
    margins: ThemeMarginsWire,
    opacity: f64,
    blend: &'static str,
    texture: bool,
    first_page_cover: bool,
    is_custom: bool,
    custom_name: Option<String>,
    fit: Option<&'static str>,
}

impl From<&ThemeConfig> for ThemeConfigWire {
    fn from(c: &ThemeConfig) -> Self {
        Self {
            theme_id: c.theme_id.clone(),
            variant_id: c.variant_id.clone(),
            palette: (&c.palette).into(),
            fonts: (&c.fonts).into(),
            margins: c.margins.into(),
            opacity: c.opacity,
            blend: c.blend.as_str(),
            texture: c.texture,
            first_page_cover: c.first_page_cover,
            is_custom: c.is_custom,
            custom_name: c.custom_name.clone(),
            fit: c.fit.map(BackgroundFit::as_str),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PageThemeInfoWire {
    page_id: String,
    role: &'static str,
    effective_theme_id: Option<String>,
    effective_variant_id: Option<String>,
    opacity: f64,
    blend: &'static str,
    texture: bool,
    fit: &'static str,
    is_custom: bool,
    hidden: bool,
    has_override: bool,
    has_theme_layer: bool,
    backdrop_kind: String,
}

impl From<&PageThemeInfo> for PageThemeInfoWire {
    fn from(p: &PageThemeInfo) -> Self {
        Self {
            page_id: p.page_id.clone(),
            role: p.role.as_str(),
            effective_theme_id: p.effective_theme_id.clone(),
            effective_variant_id: p.effective_variant_id.clone(),
            opacity: p.opacity,
            blend: p.blend.as_str(),
            texture: p.texture,
            fit: p.fit.as_str(),
            is_custom: p.is_custom,
            hidden: p.hidden,
            has_override: p.has_override,
            has_theme_layer: p.has_theme_layer,
            backdrop_kind: p.backdrop_kind.clone(),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DocumentThemeStateWire {
    default_theme: Option<ThemeConfigWire>,
    pages: Vec<PageThemeInfoWire>,
}

impl From<&DocumentThemeState> for DocumentThemeStateWire {
    fn from(s: &DocumentThemeState) -> Self {
        Self {
            default_theme: s.default_theme.as_ref().map(Into::into),
            pages: s.pages.iter().map(Into::into).collect(),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApplyThemeRequestWire {
    theme_id: String,
    variant_id: String,
    scope: String,
    #[serde(default)]
    page_ids: Option<Vec<String>>,
    #[serde(default)]
    role: Option<String>,
    opacity: f64,
    blend: String,
    texture: bool,
    #[serde(default)]
    remove_white_backdrop: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SetPageThemeRoleRequestWire {
    page_id: String,
    role: String,
    #[serde(default)]
    hidden: bool,
    #[serde(default)]
    opacity: Option<f64>,
    #[serde(default)]
    blend: Option<String>,
    #[serde(default)]
    texture: Option<bool>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ThemeChangeReply {
    dirty_pages: Vec<String>,
    state: DocumentThemeStateWire,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ThemedPageInsertedReply {
    pages_change: PagesChange,
    inserted_page_id: String,
    state: DocumentThemeStateWire,
}

fn parse_scope(scope: &str, page_ids: Option<Vec<String>>) -> Result<ThemeScope, JsError> {
    match scope {
        "all" => Ok(ThemeScope::All),
        "firstPageCover" => Ok(ThemeScope::FirstPageCover),
        "pages" => {
            let ids = page_ids
                .unwrap_or_default()
                .iter()
                .map(|id| page_id(id))
                .collect::<Result<Vec<_>, JsError>>()?;
            Ok(ThemeScope::Pages(ids))
        }
        other => Err(JsError::new(&format!("unknown theme scope: {other}"))),
    }
}

#[wasm_bindgen]
impl Engine {
    #[wasm_bindgen(js_name = themeCatalog)]
    pub fn theme_catalog(&self) -> Result<JsValue, JsError> {
        let catalog: Vec<ThemeDefinitionWire> = builtin_themes().iter().map(Into::into).collect();
        reply(&catalog)
    }

    #[wasm_bindgen(js_name = documentTheme)]
    pub fn document_theme(&self) -> Result<JsValue, JsError> {
        let state = self.document()?.document_theme().map_err(fail)?;
        reply(&DocumentThemeStateWire::from(&state))
    }

    #[wasm_bindgen(js_name = applyTheme)]
    pub fn apply_theme(&mut self, request: JsValue) -> Result<JsValue, JsError> {
        let req: ApplyThemeRequestWire = serde_wasm_bindgen::from_value(request)?;
        let scope = parse_scope(&req.scope, req.page_ids)?;
        let role = req.role.as_deref().and_then(ThemeRole::parse);
        let blend = ThemeBlend::parse(&req.blend).unwrap_or(ThemeBlend::Behind);
        self.draft = None;
        let dirty = self
            .document_mut()?
            .apply_theme(ApplyThemeRequest {
                theme_id: req.theme_id,
                variant_id: req.variant_id,
                scope,
                role,
                opacity: req.opacity,
                blend,
                texture: req.texture,
                remove_white_backdrop: req.remove_white_backdrop,
            })
            .map_err(fail)?;
        let state = self.document()?.document_theme().map_err(fail)?;
        reply(&ThemeChangeReply {
            dirty_pages: dirty.into_iter().map(|id| id.to_string()).collect(),
            state: DocumentThemeStateWire::from(&state),
        })
    }

    #[wasm_bindgen(js_name = setPageThemeRole)]
    pub fn set_page_theme_role(&mut self, request: JsValue) -> Result<JsValue, JsError> {
        let req: SetPageThemeRoleRequestWire = serde_wasm_bindgen::from_value(request)?;
        let pid = page_id(&req.page_id)?;
        let role = ThemeRole::parse(&req.role).unwrap_or(ThemeRole::Content);
        let blend = req.blend.as_deref().and_then(ThemeBlend::parse);
        self.draft = None;
        let dirty = self
            .document_mut()?
            .set_page_theme_role(pid, role, req.hidden, req.opacity, blend, req.texture)
            .map_err(fail)?;
        let state = self.document()?.document_theme().map_err(fail)?;
        reply(&ThemeChangeReply {
            dirty_pages: dirty.into_iter().map(|id| id.to_string()).collect(),
            state: DocumentThemeStateWire::from(&state),
        })
    }

    #[wasm_bindgen(js_name = setCustomBackground)]
    pub fn set_custom_background(
        &mut self,
        name: &str,
        bytes: Vec<u8>,
        fit: &str,
        scope: &str,
        page_ids: Option<Vec<String>>,
        opacity: f64,
        blend: &str,
        remove_white_backdrop: bool,
    ) -> Result<JsValue, JsError> {
        let scope = parse_scope(scope, page_ids)?;
        let fit = BackgroundFit::parse(fit).unwrap_or(BackgroundFit::Cover);
        let blend = ThemeBlend::parse(blend).unwrap_or(ThemeBlend::Behind);
        self.draft = None;
        let dirty = self
            .document_mut()?
            .set_custom_background(
                CustomBackground { name: name.to_string(), bytes, fit },
                scope,
                opacity,
                blend,
                remove_white_backdrop,
            )
            .map_err(fail)?;
        let state = self.document()?.document_theme().map_err(fail)?;
        reply(&ThemeChangeReply {
            dirty_pages: dirty.into_iter().map(|id| id.to_string()).collect(),
            state: DocumentThemeStateWire::from(&state),
        })
    }

    #[wasm_bindgen(js_name = removeTheme)]
    pub fn remove_theme(&mut self, page_ids: Option<Vec<String>>) -> Result<JsValue, JsError> {
        let ids = page_ids
            .map(|list| list.iter().map(|id| page_id(id)).collect::<Result<Vec<_>, JsError>>())
            .transpose()?;
        self.draft = None;
        let dirty = self.document_mut()?.remove_theme(ids.as_deref()).map_err(fail)?;
        let state = self.document()?.document_theme().map_err(fail)?;
        reply(&ThemeChangeReply {
            dirty_pages: dirty.into_iter().map(|id| id.to_string()).collect(),
            state: DocumentThemeStateWire::from(&state),
        })
    }

    #[wasm_bindgen(js_name = insertBlankPageWithTheme)]
    pub fn insert_blank_page_with_theme(
        &mut self,
        before: Option<String>,
        width: f64,
        height: f64,
        inherit_theme: bool,
    ) -> Result<JsValue, JsError> {
        let before = before.as_deref().map(page_id).transpose()?;
        self.draft = None;
        let inserted = self
            .document_mut()?
            .insert_blank_page_with_theme(before, (width, height), inherit_theme)
            .map_err(fail)?;
        let state = self.document()?.document_theme().map_err(fail)?;
        let summaries = self.document()?.view(&self.library).summaries().map_err(fail)?;
        reply(&ThemedPageInsertedReply {
            pages_change: PagesChange {
                pages: summaries.iter().map(crate::replies::PageSummaryReply::from).collect(),
                dirty_pages: Vec::new(),
            },
            inserted_page_id: inserted.to_string(),
            state: DocumentThemeStateWire::from(&state),
        })
    }

    #[wasm_bindgen(js_name = insertThemedPage)]
    pub fn insert_themed_page(
        &mut self,
        before: Option<String>,
        width: f64,
        height: f64,
        role: &str,
        theme_id: Option<String>,
        variant_id: Option<String>,
    ) -> Result<JsValue, JsError> {
        let before = before.as_deref().map(page_id).transpose()?;
        let role = ThemeRole::parse(role).unwrap_or(ThemeRole::Content);
        self.draft = None;
        let inserted = {
            let document = self.document.as_mut().ok_or_else(|| JsError::new("no document is open"))?;
            document
                .insert_themed_page(
                    before,
                    width,
                    height,
                    role,
                    theme_id.as_deref(),
                    variant_id.as_deref(),
                    &self.library,
                )
                .map_err(fail)?
        };
        let state = self.document()?.document_theme().map_err(fail)?;
        let summaries = self.document()?.view(&self.library).summaries().map_err(fail)?;
        reply(&ThemedPageInsertedReply {
            pages_change: PagesChange {
                pages: summaries.iter().map(crate::replies::PageSummaryReply::from).collect(),
                dirty_pages: Vec::new(),
            },
            inserted_page_id: inserted.to_string(),
            state: DocumentThemeStateWire::from(&state),
        })
    }

    #[wasm_bindgen(js_name = restylePageWithTheme)]
    pub fn restyle_page_with_theme(&mut self, page: &str) -> Result<JsValue, JsError> {
        let pid = page_id(page)?;
        self.draft = None;
        let dirty = {
            let document = self.document.as_mut().ok_or_else(|| JsError::new("no document is open"))?;
            document.restyle_page_with_theme(pid, &self.library).map_err(fail)?
        };
        reply(&ChangeReply {
            dirty_pages: dirty.into_iter().map(|id| id.to_string()).collect(),
            ui_state: None,
        })
    }
}
