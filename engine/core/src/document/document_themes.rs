use std::collections::{BTreeMap, HashMap};

use crate::crypt::EditRight;
use crate::document::Document;
use crate::edit::{BulkTextEdit, BulkTextTarget, FontPick, NewParagraph, PageText, TextStyle, plan_bulk_text_edit};
use crate::error::{Error, Result};
use crate::fonts::FontLibrary;
use crate::geometry::Rect;
use crate::organize::PageList;
use crate::page_images::ImageFile;
use crate::page_vectors::{PlacedVector, VectorEdit, VectorStylePatch};
use crate::pages::{Page, PageId, PageTree};
use crate::syntax::{Dict, ObjId, Object};
use crate::themes::{
    ApplyThemeRequest, BackgroundFit, BackdropDetection, CustomBackground, DocumentThemeState, PageThemeInfo,
    PageThemeOverride, ThemeBlend, ThemeConfig, ThemeRole, ThemeScope, apply_form_to_page,
    build_custom_image_form, build_theme_form, builtin_theme, detect_page_backdrop, read_document_theme,
    read_page_theme_override, remove_theme_from_page, resolve_variant, strip_white_backdrop_from_page,
    write_document_theme, write_page_theme_override,
};
use crate::themes::theme_pdf::page_has_theme_layer;

impl Document {
    pub fn document_theme(&self) -> Result<DocumentThemeState> {
        let default_theme = read_document_theme(&self.store)?;
        let pages = PageTree::new(&self.store).pages()?;
        let mut page_infos = Vec::with_capacity(pages.len());

        for (index, page) in pages.iter().enumerate() {
            let ov = read_page_theme_override(&self.store, page.id.0)?;
            let backdrop = detect_page_backdrop(&self.store, page)?;
            let has_override = ov.is_some();

            let default_role = match &default_theme {
                Some(cfg) if cfg.first_page_cover && index == 0 => ThemeRole::Cover,
                _ => ThemeRole::Content,
            };

            let role = ov.as_ref().and_then(|o| o.role).unwrap_or(default_role);
            let hidden = ov.as_ref().is_some_and(|o| o.hidden);
            let effective_theme_id =
                ov.as_ref().and_then(|o| o.theme_id.clone()).or_else(|| default_theme.as_ref().map(|d| d.theme_id.clone()));
            let effective_variant_id = ov
                .as_ref()
                .and_then(|o| o.variant_id.clone())
                .or_else(|| default_theme.as_ref().map(|d| d.variant_id.clone()));
            let opacity = ov
                .as_ref()
                .and_then(|o| o.opacity)
                .or_else(|| default_theme.as_ref().map(|d| d.opacity))
                .unwrap_or(1.0);
            let blend = ov
                .as_ref()
                .and_then(|o| o.blend)
                .or_else(|| default_theme.as_ref().map(|d| d.blend))
                .unwrap_or(ThemeBlend::Behind);
            let texture = ov
                .as_ref()
                .and_then(|o| o.texture)
                .or_else(|| default_theme.as_ref().map(|d| d.texture))
                .unwrap_or(false);
            let fit = ov
                .as_ref()
                .and_then(|o| o.fit)
                .or_else(|| default_theme.as_ref().and_then(|d| d.fit))
                .unwrap_or(BackgroundFit::Cover);
            let is_custom = ov
                .as_ref()
                .map(|o| o.is_custom)
                .or_else(|| default_theme.as_ref().map(|d| d.is_custom))
                .unwrap_or(false);

            page_infos.push(PageThemeInfo {
                page_id: page.id.to_string(),
                role,
                effective_theme_id,
                effective_variant_id,
                opacity,
                blend,
                texture,
                fit,
                is_custom,
                hidden,
                has_override,
                has_theme_layer: page_has_theme_layer(&self.store, page),
                backdrop_kind: backdrop.kind.as_str().to_string(),
            });
        }

        Ok(DocumentThemeState { default_theme, pages: page_infos })
    }

    pub fn detect_opaque_backdrop(&self, page_id: PageId) -> Result<BackdropDetection> {
        let page = self.page(page_id)?;
        detect_page_backdrop(&self.store, &page)
    }

    pub fn apply_theme(&mut self, request: ApplyThemeRequest) -> Result<Vec<PageId>> {
        self.require(EditRight::ModifyContent)?;
        let theme = builtin_theme(&request.theme_id)
            .ok_or_else(|| Error::unsupported(format!("unknown theme: {}", request.theme_id)))?;
        let variant = resolve_variant(&theme, &request.variant_id);
        let opacity = request.opacity.clamp(0.05, 1.0);
        let all_pages = PageTree::new(&self.store).pages()?;

        let first_page_cover = matches!(request.scope, ThemeScope::FirstPageCover);
        let config = ThemeConfig {
            theme_id: theme.id.clone(),
            variant_id: variant.id.clone(),
            palette: variant.palette.clone(),
            fonts: theme.fonts.clone(),
            margins: theme.margins,
            opacity,
            blend: request.blend,
            texture: request.texture && theme.has_texture,
            first_page_cover,
            is_custom: false,
            custom_name: None,
            fit: None,
        };

        let mut dirty = Vec::new();
        let target_ids: Option<Vec<PageId>> = match &request.scope {
            ThemeScope::All | ThemeScope::FirstPageCover => None,
            ThemeScope::Pages(ids) => Some(ids.clone()),
        };

        self.store.transact("Apply design theme", "", |transaction| {
            // Update document default theme when applying document-wide
            if target_ids.is_none() {
                write_document_theme(transaction, Some(&config))?;
            } else if read_document_theme(transaction.store())?.is_none() {
                write_document_theme(transaction, Some(&config))?;
            }

            // Share Form XObjects across pages with matching (role, width, height, rotate)
            let mut form_cache: HashMap<(ThemeRole, u64, u64, u16), ObjId> = HashMap::new();

            for (index, page) in all_pages.iter().enumerate() {
                let included = match &target_ids {
                    None => true,
                    Some(ids) => ids.contains(&page.id),
                };
                if !included {
                    continue;
                }

                let existing_ov = read_page_theme_override(transaction.store(), page.id.0)?;
                let role = if let Some(explicit) = request.role {
                    explicit
                } else if target_ids.is_none() {
                    if first_page_cover && index == 0 {
                        ThemeRole::Cover
                    } else if let Some(ov_role) = existing_ov.as_ref().and_then(|o| o.role)
                        && !first_page_cover
                    {
                        ov_role
                    } else {
                        ThemeRole::Content
                    }
                } else {
                    existing_ov.as_ref().and_then(|o| o.role).unwrap_or(ThemeRole::Content)
                };

                if request.remove_white_backdrop {
                    let _ = strip_white_backdrop_from_page(transaction, page)?;
                }

                let (pw, ph) = page.display_size();
                let key = (role, (pw * 100.0).round() as u64, (ph * 100.0).round() as u64, page.rotate);
                let form_id = match form_cache.get(&key).copied() {
                    Some(id) => id,
                    None => {
                        let id = build_theme_form(
                            transaction,
                            page,
                            &theme.id,
                            &variant.palette,
                            role,
                            config.texture,
                        )?;
                        form_cache.insert(key, id);
                        id
                    }
                };

                apply_form_to_page(transaction, page, form_id, opacity, request.blend)?;

                if target_ids.is_none() {
                    // Preserve explicit non-content roles on full-doc apply unless switching FirstPageCover
                    let keep_role = if first_page_cover {
                        if index == 0 { Some(ThemeRole::Cover) } else { Some(ThemeRole::Content) }
                    } else {
                        request.role
                    };
                    if let Some(r) = keep_role {
                        write_page_theme_override(
                            transaction,
                            page.id.0,
                            Some(&PageThemeOverride {
                                role: Some(r),
                                theme_id: None,
                                variant_id: None,
                                opacity: None,
                                blend: None,
                                texture: None,
                                fit: None,
                                hidden: false,
                                is_custom: false,
                            }),
                        )?;
                    } else {
                        write_page_theme_override(transaction, page.id.0, None)?;
                    }
                } else {
                    write_page_theme_override(
                        transaction,
                        page.id.0,
                        Some(&PageThemeOverride {
                            role: Some(role),
                            theme_id: Some(theme.id.clone()),
                            variant_id: Some(variant.id.clone()),
                            opacity: Some(opacity),
                            blend: Some(request.blend),
                            texture: Some(config.texture),
                            fit: None,
                            hidden: false,
                            is_custom: false,
                        }),
                    )?;
                }

                dirty.push(page.id);
            }
            Ok(())
        })?;

        Ok(dirty)
    }

    pub fn set_page_theme_role(
        &mut self,
        page_id: PageId,
        role: ThemeRole,
        hidden: bool,
        opacity: Option<f64>,
        blend: Option<ThemeBlend>,
        texture: Option<bool>,
    ) -> Result<Vec<PageId>> {
        self.require(EditRight::ModifyContent)?;
        let page = self.page(page_id)?;
        let default_theme = read_document_theme(&self.store)?
            .ok_or_else(|| Error::unsupported("no theme is applied to this document yet"))?;
        let existing_ov = read_page_theme_override(&self.store, page.id.0)?;

        let eff_theme_id = existing_ov
            .as_ref()
            .and_then(|o| o.theme_id.clone())
            .unwrap_or_else(|| default_theme.theme_id.clone());
        let eff_variant_id = existing_ov
            .as_ref()
            .and_then(|o| o.variant_id.clone())
            .unwrap_or_else(|| default_theme.variant_id.clone());
        let eff_opacity = opacity
            .or_else(|| existing_ov.as_ref().and_then(|o| o.opacity))
            .unwrap_or(default_theme.opacity)
            .clamp(0.05, 1.0);
        let eff_blend = blend.or_else(|| existing_ov.as_ref().and_then(|o| o.blend)).unwrap_or(default_theme.blend);
        let eff_texture =
            texture.or_else(|| existing_ov.as_ref().and_then(|o| o.texture)).unwrap_or(default_theme.texture);

        self.store.transact("Change page theme", "", |transaction| {
            if hidden {
                remove_theme_from_page(transaction, &page)?;
            } else if let Some(theme) = builtin_theme(&eff_theme_id) {
                let variant = resolve_variant(&theme, &eff_variant_id);
                let form_id = build_theme_form(
                    transaction,
                    &page,
                    &theme.id,
                    &variant.palette,
                    role,
                    eff_texture && theme.has_texture,
                )?;
                apply_form_to_page(transaction, &page, form_id, eff_opacity, eff_blend)?;
            }

            write_page_theme_override(
                transaction,
                page.id.0,
                Some(&PageThemeOverride {
                    role: Some(role),
                    theme_id: existing_ov.as_ref().and_then(|o| o.theme_id.clone()),
                    variant_id: existing_ov.as_ref().and_then(|o| o.variant_id.clone()),
                    opacity: Some(eff_opacity),
                    blend: Some(eff_blend),
                    texture: Some(eff_texture),
                    fit: existing_ov.as_ref().and_then(|o| o.fit),
                    hidden,
                    is_custom: existing_ov.as_ref().is_some_and(|o| o.is_custom),
                }),
            )?;
            Ok(())
        })?;

        Ok(vec![page_id])
    }

    pub fn set_custom_background(
        &mut self,
        background: CustomBackground,
        scope: ThemeScope,
        opacity: f64,
        blend: ThemeBlend,
        remove_white_backdrop: bool,
    ) -> Result<Vec<PageId>> {
        self.require(EditRight::ModifyContent)?;
        let image = ImageFile::read(&background.bytes)?;
        let clamped_opacity = opacity.clamp(0.05, 1.0);
        let all_pages = PageTree::new(&self.store).pages()?;
        let target_ids: Option<Vec<PageId>> = match &scope {
            ThemeScope::All | ThemeScope::FirstPageCover => None,
            ThemeScope::Pages(ids) => Some(ids.clone()),
        };

        let mut dirty = Vec::new();
        self.store.transact("Apply custom background", "", |transaction| {
            let mut form_cache: HashMap<(u64, u64, u16), ObjId> = HashMap::new();
            let base_theme = read_document_theme(transaction.store())?;

            if target_ids.is_none() {
                let default = builtin_theme("flow-wave").expect("flow-wave exists");
                let var = resolve_variant(&default, &default.default_variant);
                let cfg = ThemeConfig {
                    theme_id: format!("custom:{}", background.name),
                    variant_id: "custom".into(),
                    palette: base_theme.as_ref().map(|t| t.palette.clone()).unwrap_or(var.palette),
                    fonts: base_theme.as_ref().map(|t| t.fonts.clone()).unwrap_or(default.fonts),
                    margins: base_theme.as_ref().map(|t| t.margins).unwrap_or(default.margins),
                    opacity: clamped_opacity,
                    blend,
                    texture: false,
                    first_page_cover: false,
                    is_custom: true,
                    custom_name: Some(background.name.clone()),
                    fit: Some(background.fit),
                };
                write_document_theme(transaction, Some(&cfg))?;
            }

            for page in &all_pages {
                if let Some(ids) = &target_ids
                    && !ids.contains(&page.id)
                {
                    continue;
                }
                if remove_white_backdrop {
                    let _ = strip_white_backdrop_from_page(transaction, page)?;
                }
                let (pw, ph) = page.display_size();
                let key = ((pw * 100.0).round() as u64, (ph * 100.0).round() as u64, page.rotate);
                let form_id = match form_cache.get(&key).copied() {
                    Some(id) => id,
                    None => {
                        let id = build_custom_image_form(
                            transaction,
                            page,
                            &image.streams,
                            image.orientation,
                            image.natural_size,
                            background.fit,
                        )?;
                        form_cache.insert(key, id);
                        id
                    }
                };
                apply_form_to_page(transaction, page, form_id, clamped_opacity, blend)?;
                write_page_theme_override(
                    transaction,
                    page.id.0,
                    Some(&PageThemeOverride {
                        role: Some(ThemeRole::Content),
                        theme_id: Some(format!("custom:{}", background.name)),
                        variant_id: Some("custom".into()),
                        opacity: Some(clamped_opacity),
                        blend: Some(blend),
                        texture: Some(false),
                        fit: Some(background.fit),
                        hidden: false,
                        is_custom: true,
                    }),
                )?;
                dirty.push(page.id);
            }
            Ok(())
        })?;

        Ok(dirty)
    }

    pub fn remove_theme(&mut self, page_ids: Option<&[PageId]>) -> Result<Vec<PageId>> {
        self.require(EditRight::ModifyContent)?;
        let all_pages = PageTree::new(&self.store).pages()?;
        let mut dirty = Vec::new();
        self.store.transact("Remove theme", "", |transaction| {
            if page_ids.is_none() {
                write_document_theme(transaction, None)?;
            }
            for page in &all_pages {
                if let Some(ids) = page_ids
                    && !ids.contains(&page.id)
                {
                    continue;
                }
                remove_theme_from_page(transaction, page)?;
                write_page_theme_override(transaction, page.id.0, None)?;
                dirty.push(page.id);
            }
            Ok(())
        })?;
        Ok(dirty)
    }

    pub fn insert_blank_page_with_theme(
        &mut self,
        before: Option<PageId>,
        (width, height): (f64, f64),
        inherit_theme: bool,
    ) -> Result<PageId> {
        self.require(EditRight::Assemble)?;
        let default_theme = if inherit_theme { read_document_theme(&self.store)? } else { None };
        let id = self.store.transact("Insert page", "", |transaction| {
            let mut list = PageList::flatten(transaction)?;
            let page_dict: Dict = [
                ("Type", Object::Name("Page".into())),
                ("Parent", Object::Ref(list.root())),
                ("MediaBox", Rect::new(0.0, 0.0, width, height).to_object()),
                ("Resources", Object::Dict(Dict::new())),
            ]
            .into_iter()
            .map(|(k, v)| (k.into(), v))
            .collect();
            let allocated = transaction.allocate(Object::Dict(page_dict));
            let at = list.position_before(before.map(|p| p.0));
            list.insert(at, &[allocated]);
            list.write(transaction)?;

            if let Some(cfg) = &default_theme
                && !cfg.is_custom
                && let Some(theme) = builtin_theme(&cfg.theme_id)
            {
                let variant = resolve_variant(&theme, &cfg.variant_id);
                let page = Page {
                    id: PageId(allocated),
                    parent: Some(list.root()),
                    media_box: Rect::new(0.0, 0.0, width, height),
                    crop_box: None,
                    rotate: 0,
                    resources: Dict::new(),
                    contents: Vec::new(),
                };
                let form_id = build_theme_form(
                    transaction,
                    &page,
                    &theme.id,
                    &variant.palette,
                    ThemeRole::Content,
                    cfg.texture && theme.has_texture,
                )?;
                apply_form_to_page(transaction, &page, form_id, cfg.opacity, cfg.blend)?;
            }

            Ok(PageId(allocated))
        })?;
        Ok(id)
    }

    pub fn insert_themed_page(
        &mut self,
        before: Option<PageId>,
        width: f64,
        height: f64,
        role: ThemeRole,
        theme_id: Option<&str>,
        variant_id: Option<&str>,
        library: &FontLibrary,
    ) -> Result<PageId> {
        self.require(EditRight::Assemble)?;
        self.require(EditRight::ModifyContent)?;

        let doc_theme = read_document_theme(&self.store)?;
        let resolved_theme_id = theme_id
            .map(String::from)
            .or_else(|| doc_theme.as_ref().filter(|d| !d.is_custom).map(|d| d.theme_id.clone()))
            .unwrap_or_else(|| "flow-wave".into());
        let theme = builtin_theme(&resolved_theme_id)
            .ok_or_else(|| Error::unsupported(format!("unknown theme: {resolved_theme_id}")))?;
        let resolved_variant_id = variant_id
            .map(String::from)
            .or_else(|| doc_theme.as_ref().map(|d| d.variant_id.clone()))
            .unwrap_or_else(|| theme.default_variant.clone());
        let variant = resolve_variant(&theme, &resolved_variant_id);
        let opacity = doc_theme.as_ref().map(|d| d.opacity).unwrap_or(1.0);
        let blend = doc_theme.as_ref().map(|d| d.blend).unwrap_or(ThemeBlend::Behind);
        let texture = doc_theme.as_ref().map(|d| d.texture).unwrap_or(theme.has_texture) && theme.has_texture;
        let margins = theme.margins_for(role);

        // 1. Insert the blank page & attach its theme background
        let page_id = self.store.transact("Insert themed page", "", |transaction| {
            let mut list = PageList::flatten(transaction)?;
            let page_dict: Dict = [
                ("Type", Object::Name("Page".into())),
                ("Parent", Object::Ref(list.root())),
                ("MediaBox", Rect::new(0.0, 0.0, width, height).to_object()),
                ("Resources", Object::Dict(Dict::new())),
            ]
            .into_iter()
            .map(|(k, v)| (k.into(), v))
            .collect();
            let allocated = transaction.allocate(Object::Dict(page_dict));
            let at = list.position_before(before.map(|p| p.0));
            list.insert(at, &[allocated]);
            list.write(transaction)?;

            let page = Page {
                id: PageId(allocated),
                parent: Some(list.root()),
                media_box: Rect::new(0.0, 0.0, width, height),
                crop_box: None,
                rotate: 0,
                resources: Dict::new(),
                contents: Vec::new(),
            };
            let form_id =
                build_theme_form(transaction, &page, &theme.id, &variant.palette, role, texture)?;
            apply_form_to_page(transaction, &page, form_id, opacity, blend)?;
            write_page_theme_override(
                transaction,
                allocated,
                Some(&PageThemeOverride {
                    role: Some(role),
                    theme_id: Some(theme.id.clone()),
                    variant_id: Some(variant.id.clone()),
                    opacity: Some(opacity),
                    blend: Some(blend),
                    texture: Some(texture),
                    fit: None,
                    hidden: false,
                    is_custom: false,
                }),
            )?;
            Ok(PageId(allocated))
        })?;

        // 2. Add editable placeholder text blocks inside the safe margin zone
        let heading_face = theme.fonts.heading.to_fallback_face();
        let body_face = theme.fonts.body.to_fallback_face();
        let placeholders: Vec<(f64, f64, crate::fonts::FallbackFace, f64, [f64; 3], &str)> = match role {
            ThemeRole::Cover => vec![
                (margins.left, height * 0.34, heading_face, 38.0, variant.palette.dark, "Document Title"),
                (margins.left, height * 0.43, body_face, 18.0, variant.palette.primary, "Subtitle or presenter name"),
                (margins.left, height * 0.50, body_face, 12.0, variant.palette.muted, "Date · Organization"),
            ],
            ThemeRole::Divider => vec![
                (margins.left, height * 0.40, body_face, 12.0, variant.palette.primary, "SECTION 01"),
                (margins.left, height * 0.45, heading_face, 30.0, variant.palette.dark, "Section Heading"),
                (margins.left, height * 0.52, body_face, 13.0, variant.palette.muted, "Brief overview of this section"),
            ],
            ThemeRole::Content => vec![
                (margins.left, margins.top + 8.0, heading_face, 22.0, variant.palette.dark, "Page Heading"),
                (
                    margins.left,
                    margins.top + 46.0,
                    body_face,
                    11.5,
                    variant.palette.ink,
                    "Click to edit this text. New content snaps cleanly to the theme margins.",
                ),
            ],
            ThemeRole::Closing => vec![
                (margins.left, height * 0.38, heading_face, 34.0, variant.palette.dark, "Thank You"),
                (margins.left, height * 0.46, body_face, 15.0, variant.palette.primary, "Questions & Next Steps"),
                (margins.left, height * 0.53, body_face, 12.0, variant.palette.muted, "email@example.com · website.com"),
            ],
        };

        for (x, y, face, size, color, text) in placeholders {
            let plan = NewParagraph {
                page: page_id,
                at: (x, y),
                face,
                catalog: None,
                size,
                color,
                text: text.to_string(),
            }
            .plan(&self.store, library)?;
            self.apply(&plan, "")?;
        }

        Ok(page_id)
    }

    pub fn restyle_page_with_theme(&mut self, page_id: PageId, library: &FontLibrary) -> Result<Vec<PageId>> {
        self.require(EditRight::ModifyContent)?;
        let default_theme = read_document_theme(&self.store)?
            .ok_or_else(|| Error::unsupported("no theme is applied to this document yet"))?;
        let page_ov = read_page_theme_override(&self.store, page_id.0)?;
        let palette = page_ov
            .as_ref()
            .and_then(|o| o.theme_id.as_deref())
            .and_then(builtin_theme)
            .map(|t| {
                let vid = page_ov.as_ref().and_then(|o| o.variant_id.as_deref()).unwrap_or(&default_theme.variant_id);
                resolve_variant(&t, vid).palette
            })
            .unwrap_or_else(|| default_theme.palette.clone());

        let page_text = PageText::extract(&self.store, &self.caches.fonts, library, page_id)?;
        let mut line_sizes: BTreeMap<usize, f64> = BTreeMap::new();
        for (line_idx, line) in page_text.layout.lines().iter().enumerate() {
            let max_size = (line.bottom - line.top).abs();
            if max_size > 0.0 {
                line_sizes.insert(line_idx, max_size);
            }
        }

        let mut sorted_sizes: Vec<f64> = line_sizes.values().copied().collect();
        sorted_sizes.sort_by(|a, b| a.total_cmp(b));
        let median = if sorted_sizes.is_empty() {
            12.0
        } else {
            sorted_sizes[sorted_sizes.len() / 2]
        };
        let heading_threshold = median * 1.25;

        let heading_lines: Vec<usize> =
            line_sizes.iter().filter(|(_, s)| **s >= heading_threshold).map(|(i, _)| *i).collect();
        let body_lines: Vec<usize> =
            line_sizes.iter().filter(|(_, s)| **s < heading_threshold).map(|(i, _)| *i).collect();

        let heading_face = default_theme.fonts.heading.to_fallback_face();
        let body_face = default_theme.fonts.body.to_fallback_face();

        let heading_plan = if !heading_lines.is_empty() {
            Some(plan_bulk_text_edit(
                &self.store,
                &self.caches.fonts,
                library,
                &BulkTextEdit {
                    targets: vec![BulkTextTarget { page: page_id, lines: heading_lines, replacement_text: None }],
                    replace: None,
                    style: Some(TextStyle {
                        font: Some(FontPick::Bundled(heading_face.family)),
                        bold: Some(heading_face.bold),
                        italic: Some(heading_face.italic),
                        size: None,
                        color: Some(palette.dark),
                    }),
                    offset: None,
                    width: None,
                },
            )?)
        } else {
            None
        };

        let body_plan = if !body_lines.is_empty() {
            Some(plan_bulk_text_edit(
                &self.store,
                &self.caches.fonts,
                library,
                &BulkTextEdit {
                    targets: vec![BulkTextTarget { page: page_id, lines: body_lines, replacement_text: None }],
                    replace: None,
                    style: Some(TextStyle {
                        font: Some(FontPick::Bundled(body_face.family)),
                        bold: Some(body_face.bold),
                        italic: Some(body_face.italic),
                        size: None,
                        color: Some(palette.ink),
                    }),
                    offset: None,
                    width: None,
                },
            )?)
        } else {
            None
        };

        // Plan vector accent restyling for non-white filled shapes (skipping theme XObject automatically)
        let page = self.page(page_id)?;
        let vectors = PlacedVector::on_page(&self.store, &page)?;
        let accent_indices: Vec<usize> = vectors
            .iter()
            .enumerate()
            .filter(|(_, v)| {
                v.style.fill_color.is_some_and(|[r, g, b]| !(r > 0.96 && g > 0.96 && b > 0.96))
                    && v.frame.width * v.frame.height < (page.display_size().0 * page.display_size().1) * 0.7
            })
            .map(|(i, _)| i)
            .collect();
        let vector_edit = if !accent_indices.is_empty() {
            let patch = VectorStylePatch {
                stroke_color: None,
                fill_color: Some(Some(palette.primary)),
                line_width: None,
                dash: None,
            };
            VectorEdit::plan_restyle_across_pages(&self.store, &[(page.clone(), accent_indices)], &patch)
                .ok()
                .map(|(edits, _)| edits)
        } else {
            None
        };

        self.store.transact("Restyle page with theme", "", |transaction| {
            if let Some(plan) = &heading_plan {
                plan.apply(transaction)?;
            }
            if let Some(plan) = &body_plan {
                plan.apply(transaction)?;
            }
            if let Some(edits) = &vector_edit {
                for edit in edits {
                    let _ = edit.apply(transaction);
                }
            }
            Ok(())
        })?;

        Ok(vec![page_id])
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::content::Drawings;
    use crate::organize::blank_document;
    use crate::themes::BackdropKind;

    fn test_library() -> FontLibrary {
        FontLibrary::new()
    }

    #[test]
    fn apply_theme_persists_across_save_and_excludes_from_drawings() {
        let mut doc = Document::open(blank_document(), "").expect("open blank");
        let p1 = doc.insert_blank_page(None, (595.0, 842.0)).unwrap();
        let p2 = doc.insert_blank_page(None, (595.0, 842.0)).unwrap();

        let dirty = doc
            .apply_theme(ApplyThemeRequest {
                theme_id: "tech-corners".into(),
                variant_id: "cyan-navy".into(),
                scope: ThemeScope::FirstPageCover,
                role: None,
                opacity: 0.9,
                blend: ThemeBlend::Behind,
                texture: true,
                remove_white_backdrop: true,
            })
            .expect("apply theme");
        assert_eq!(dirty.len(), 2);

        let state = doc.document_theme().unwrap();
        assert_eq!(state.default_theme.as_ref().unwrap().theme_id, "tech-corners");
        assert_eq!(state.pages[0].role, ThemeRole::Cover);
        assert_eq!(state.pages[1].role, ThemeRole::Content);
        assert!(state.pages[0].has_theme_layer);
        assert!(state.pages[1].has_theme_layer);

        // Drawings walker must exclude the theme Form XObject completely
        let page1 = doc.page(p1).unwrap();
        let drawings = Drawings::of(doc.store(), &page1).unwrap();
        assert!(drawings.paths.is_empty());
        assert!(drawings.images.is_empty());

        // Render check: decorative pixels must appear (not solid white)
        let lib = test_library();
        let raster = doc.view(&lib).render(p1, 0.5, None).unwrap();
        let non_white = raster.rgba.chunks_exact(4).filter(|px| px[0] < 245 || px[1] < 245 || px[2] < 245).count();
        assert!(non_white > 1000, "expected rendered theme pixels, got {non_white}");

        // Save and reopen — /PieceInfo and theme layers survive full round-trip
        let saved = doc.save(true).unwrap();
        let reopened = Document::open(saved, "").unwrap();
        let state2 = reopened.document_theme().unwrap();
        assert_eq!(state2.default_theme.as_ref().unwrap().theme_id, "tech-corners");
        assert_eq!(state2.default_theme.as_ref().unwrap().variant_id, "cyan-navy");
        assert_eq!(state2.pages[0].role, ThemeRole::Cover);
        assert_eq!(state2.pages[1].role, ThemeRole::Content);
        assert!(state2.pages[1].has_theme_layer);

        // Blank page inherits theme when inherit_theme=true
        let mut doc = reopened;
        let p3 = doc.insert_blank_page_with_theme(None, (595.0, 842.0), true).unwrap();
        let p4 = doc.insert_blank_page_with_theme(None, (595.0, 842.0), false).unwrap();
        let state3 = doc.document_theme().unwrap();
        assert!(state3.pages.iter().find(|p| p.page_id == p3.to_string()).unwrap().has_theme_layer);
        assert!(!state3.pages.iter().find(|p| p.page_id == p4.to_string()).unwrap().has_theme_layer);

        // Remove single page override / theme works cleanly
        doc.remove_theme(Some(&[p2])).unwrap();
        let state4 = doc.document_theme().unwrap();
        assert!(!state4.pages.iter().find(|p| p.page_id == p2.to_string()).unwrap().has_theme_layer);
        assert!(state4.pages.iter().find(|p| p.page_id == p1.to_string()).unwrap().has_theme_layer);
    }

    #[test]
    fn all_three_reference_themes_render_cleanly_in_both_orientations() {
        let lib = test_library();
        for theme_id in ["flow-wave", "tech-corners", "corporate-wave"] {
            for (w, h) in [(595.0, 842.0), (842.0, 595.0)] {
                let mut doc = Document::open(blank_document(), "").unwrap();
                let page_id = doc.insert_blank_page(None, (w, h)).unwrap();
                doc.apply_theme(ApplyThemeRequest {
                    theme_id: theme_id.into(),
                    variant_id: String::new(),
                    scope: ThemeScope::Pages(vec![page_id]),
                    role: Some(ThemeRole::Content),
                    opacity: 1.0,
                    blend: ThemeBlend::Behind,
                    texture: true,
                    remove_white_backdrop: false,
                })
                .unwrap();
                let raster = doc.view(&lib).render(page_id, 0.5, None).unwrap();
                let colored =
                    raster.rgba.chunks_exact(4).filter(|px| px[0] < 240 || px[1] < 240 || px[2] < 240).count();
                assert!(colored > 500, "{theme_id} {w}x{h} drew only {colored} colored pixels");
            }
        }
    }

    #[test]
    fn detects_and_strips_leading_white_backdrop_rectangle() {
        let mut doc = Document::open(blank_document(), "").unwrap();
        let page_id = doc.insert_blank_page(None, (612.0, 792.0)).unwrap();
        doc.store
            .transact("Add white rect", "", |tx| {
                let stream = Object::Stream(crate::syntax::Stream {
                    dict: Dict::new(),
                    raw: std::rc::Rc::from(b"1 1 1 rg 0 0 612 792 re f 0 0 0 rg 50 700 100 20 re f\n".to_vec()),
                });
                let sid = tx.allocate(stream);
                let mut dict = tx.object(page_id.0)?.as_dict().cloned().unwrap_or_default();
                dict.insert("Contents", Object::Ref(sid));
                tx.put(page_id.0, Object::Dict(dict))
            })
            .unwrap();

        let detection = doc.detect_opaque_backdrop(page_id).unwrap();
        assert_eq!(detection.kind, BackdropKind::WhiteRect);

        doc.apply_theme(ApplyThemeRequest {
            theme_id: "flow-wave".into(),
            variant_id: "teal".into(),
            scope: ThemeScope::All,
            role: None,
            opacity: 1.0,
            blend: ThemeBlend::Behind,
            texture: false,
            remove_white_backdrop: true,
        })
        .unwrap();

        assert_eq!(doc.detect_opaque_backdrop(page_id).unwrap().kind, BackdropKind::None);
        // Multiply mode toggle and undo work cleanly
        doc.set_page_theme_role(page_id, ThemeRole::Cover, false, Some(0.75), Some(ThemeBlend::Multiply), None)
            .unwrap();
        let st = doc.document_theme().unwrap();
        assert_eq!(st.pages[0].blend, ThemeBlend::Multiply);
        assert!((st.pages[0].opacity - 0.75).abs() < 0.01);

        assert!(doc.undo().is_some());
        let st_after_undo = doc.document_theme().unwrap();
        assert_eq!(st_after_undo.pages[0].blend, ThemeBlend::Behind);
    }

    #[test]
    #[ignore = "writes rendered theme previews to PREVIEW_DIR for visual inspection"]
    fn write_theme_previews() {
        let out_dir = std::env::var("PREVIEW_DIR").expect("PREVIEW_DIR must be set");
        std::fs::create_dir_all(&out_dir).unwrap();
        let lib = test_library();
        for (theme_id, variant_id, texture) in [
            ("flow-wave", "teal", false),
            ("tech-corners", "cyan-navy", true),
            ("corporate-wave", "ocean", false),
        ] {
            let mut doc = Document::open(blank_document(), "").unwrap();
            let page_id = doc.insert_blank_page(None, (595.0, 842.0)).unwrap();
            doc.apply_theme(ApplyThemeRequest {
                theme_id: theme_id.into(),
                variant_id: variant_id.into(),
                scope: ThemeScope::All,
                role: Some(ThemeRole::Content),
                opacity: 1.0,
                blend: ThemeBlend::Behind,
                texture,
                remove_white_backdrop: false,
            })
            .unwrap();
            let raster = doc.view(&lib).render(page_id, 1.0, None).unwrap();
            let pixmap =
                tiny_skia::Pixmap::from_vec(raster.rgba, tiny_skia::IntSize::from_wh(raster.width, raster.height).unwrap())
                    .unwrap();
            pixmap.save_png(format!("{out_dir}/{theme_id}.png")).unwrap();
        }
    }
}
