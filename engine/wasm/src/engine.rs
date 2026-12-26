use tintenfisch::document::{Document, PieceInfoPayload};
use tintenfisch::edit::{BulkTextPlan, EditPlan};
use tintenfisch::error::ErrorKind;
use tintenfisch::fonts::{FallbackFace, FontLibrary};
use tintenfisch::pages::PageId;
use tintenfisch::render::Tile;
use wasm_bindgen::prelude::*;

use crate::rendered_tile::RenderedTile;
use crate::replies::{OpenReply, Opened, PageSummaryReply, fail, reply};

#[wasm_bindgen]
#[derive(Default)]
pub struct Engine {
    pub(crate) document: Option<Document>,
    pub(crate) locked: Option<Vec<u8>>,
    pub(crate) library: FontLibrary,
    pub(crate) draft: Option<Draft>,
    pub(crate) bulk_draft: Option<BulkTextPlan>,
    pub(crate) pending_piece_info: Option<PieceInfoPayload>,
    pub(crate) focused_image: Option<(PageId, usize)>,
    pub(crate) scratch_backup: Option<Box<ScratchBackup>>,
}

pub struct ScratchBackup {
    document: Option<Document>,
    locked: Option<Vec<u8>>,
    draft: Option<Draft>,
    bulk_draft: Option<BulkTextPlan>,
    pending_piece_info: Option<PieceInfoPayload>,
    focused_image: Option<(PageId, usize)>,
}

pub struct Draft {
    pub page: PageId,
    pub plan: EditPlan,
}

#[wasm_bindgen]
impl Engine {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Engine {
        Engine::default()
    }

    #[wasm_bindgen(js_name = fallbackFontFiles)]
    pub fn fallback_font_files() -> Vec<String> {
        FallbackFace::ALL.iter().map(FallbackFace::file_name).collect()
    }

    #[wasm_bindgen(js_name = registerFont)]
    pub fn register_font(&mut self, file_name: &str, bytes: Vec<u8>) -> Result<(), JsError> {
        if file_name == FontLibrary::CJK_FILE_NAME {
            self.library.register_cjk(bytes);
            if let Some(document) = &self.document {
                document.forget_fonts();
            }
            return Ok(());
        }
        let face = FallbackFace::ALL
            .into_iter()
            .find(|face| face.file_name() == file_name)
            .ok_or_else(|| JsError::new(&format!("{file_name} is not a fallback font")))?;
        self.library.register(face, bytes);
        Ok(())
    }

    #[wasm_bindgen(js_name = missingFontFiles)]
    pub fn missing_font_files(&self, page: &str) -> Result<Vec<String>, JsError> {
        if self.library.cjk_face().is_some() {
            return Ok(Vec::new());
        }
        let needed = self.document()?.view(&self.library).needs_cjk_substitute(page_id(page)?).map_err(fail)?;
        Ok(if needed { vec![FontLibrary::CJK_FILE_NAME.to_string()] } else { Vec::new() })
    }

    pub fn open(&mut self, bytes: Vec<u8>) -> Result<JsValue, JsError> {
        self.document = None;
        self.locked = None;
        self.draft = None;
        self.bulk_draft = None;
        self.pending_piece_info = None;
        self.focused_image = None;
        self.try_open(bytes, "", false)
    }

    pub fn unlock(&mut self, password: &str) -> Result<JsValue, JsError> {
        let bytes = self.locked.take().ok_or_else(|| JsError::new("no locked document is waiting"))?;
        self.try_open(bytes, password, true)
    }

    fn try_open(&mut self, bytes: Vec<u8>, password: &str, retried: bool) -> Result<JsValue, JsError> {
        match Document::open(bytes.clone(), password) {
            Ok(document) => {
                let opened = OpenReply::Opened(Opened::describe(&document).map_err(fail)?);
                self.document = Some(document);
                reply(&opened)
            }
            Err(error) if error.kind == ErrorKind::NeedsPassword => {
                self.locked = Some(bytes);
                reply(&OpenReply::Locked { wrong_password: retried })
            }
            Err(error) => Err(fail(error)),
        }
    }

    pub fn revision(&self) -> String {
        self.document.as_ref().map_or_else(String::new, Document::revision)
    }

    pub fn pages(&self) -> Result<JsValue, JsError> {
        let summaries = self.document()?.view(&self.library).summaries().map_err(fail)?;
        reply(&summaries.iter().map(PageSummaryReply::from).collect::<Vec<_>>())
    }

    #[wasm_bindgen(js_name = renderTile)]
    pub fn render_tile(
        &mut self,
        page: &str,
        scale: f64,
        x: u32,
        y: u32,
        width: u32,
        height: u32,
    ) -> Result<RenderedTile, JsError> {
        let id = page_id(page)?;
        let tile = Some(Tile { x, y, width, height });
        let library = &self.library;
        let document = self.document.as_mut().ok_or_else(|| JsError::new("no document is open"))?;
        let focused = self.focused_image.filter(|(page, _)| *page == id).map(|(_, index)| index);
        // Always prioritize the active single-paragraph draft on its own page so the
        // rendered glyphs and blinking caret always come from the exact same EditPlan.
        let raster = match (&self.draft, &self.bulk_draft) {
            (Some(draft), _) if draft.page == id => {
                document.preview(&draft.plan, library, |view| view.render(id, scale, tile)).and_then(|raster| raster)
            }
            (_, Some(bulk)) if bulk.dirty_pages().contains(&id) => {
                document.preview_bulk_text(bulk, library, |view| view.render(id, scale, tile)).and_then(|raster| raster)
            }
            _ => document.view(library).render_focused(id, scale, tile, focused),
        }
        .map_err(fail)?;
        Ok(RenderedTile { width: raster.width, height: raster.height, rgba: raster.rgba })
    }

    pub fn save(&self, optimize: bool) -> Result<Vec<u8>, JsError> {
        self.document()?.save(optimize).map_err(fail)
    }

    #[wasm_bindgen(js_name = beginScratch)]
    pub fn begin_scratch(&mut self, bytes: Vec<u8>) -> Result<JsValue, JsError> {
        let backup = ScratchBackup {
            document: self.document.take(),
            locked: self.locked.take(),
            draft: self.draft.take(),
            bulk_draft: self.bulk_draft.take(),
            pending_piece_info: self.pending_piece_info.take(),
            focused_image: self.focused_image.take(),
        };
        match Document::open(bytes, "") {
            Ok(doc) => match doc.view(&self.library).summaries() {
                Ok(summaries) => {
                    self.scratch_backup = Some(Box::new(backup));
                    self.document = Some(doc);
                    reply(&summaries.iter().map(PageSummaryReply::from).collect::<Vec<_>>())
                }
                Err(err) => {
                    self.restore_backup(backup);
                    Err(fail(err))
                }
            },
            Err(err) => {
                self.restore_backup(backup);
                Err(fail(err))
            }
        }
    }

    #[wasm_bindgen(js_name = endScratch)]
    pub fn end_scratch(&mut self) {
        if let Some(backup) = self.scratch_backup.take() {
            self.restore_backup(*backup);
        }
    }

    fn restore_backup(&mut self, backup: ScratchBackup) {
        self.document = backup.document;
        self.locked = backup.locked;
        self.draft = backup.draft;
        self.bulk_draft = backup.bulk_draft;
        self.pending_piece_info = backup.pending_piece_info;
        self.focused_image = backup.focused_image;
    }

    pub(crate) fn document(&self) -> Result<&Document, JsError> {
        self.document.as_ref().ok_or_else(|| JsError::new("no document is open"))
    }

    pub(crate) fn document_mut(&mut self) -> Result<&mut Document, JsError> {
        self.document.as_mut().ok_or_else(|| JsError::new("no document is open"))
    }
}

pub fn page_id(page: &str) -> Result<PageId, JsError> {
    page.parse().map_err(|_| JsError::new(&format!("{page} is not a page id")))
}
