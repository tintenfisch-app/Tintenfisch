use serde::Deserialize;
use tintenfisch::document::Document;
use tintenfisch::error::ErrorKind;
use tintenfisch::pages::PageId;
use wasm_bindgen::prelude::*;

use crate::engine::{Engine, page_id};
use crate::replies::{InsertDetailedReply, InsertReply, PageMapEntry, PageSummaryReply, PagesChange, fail, reply};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SectionExportArg {
    title: String,
    page_ids: Vec<String>,
}

#[wasm_bindgen]
impl Engine {
    #[wasm_bindgen(js_name = rotatePages)]
    pub fn rotate_pages(&mut self, pages: Vec<String>, quarter_turns: i32) -> Result<JsValue, JsError> {
        let ids = page_ids(&pages)?;
        self.organize(|document| document.rotate_pages(&ids, quarter_turns as i64))?;
        self.pages_change(pages)
    }

    #[wasm_bindgen(js_name = deletePages)]
    pub fn delete_pages(&mut self, pages: Vec<String>) -> Result<JsValue, JsError> {
        let ids = page_ids(&pages)?;
        self.organize(|document| document.delete_pages(&ids))?;
        self.pages_change(Vec::new())
    }

    #[wasm_bindgen(js_name = movePages)]
    pub fn move_pages(&mut self, pages: Vec<String>, before: Option<String>) -> Result<JsValue, JsError> {
        let (ids, before) = (page_ids(&pages)?, before.as_deref().map(page_id).transpose()?);
        self.organize(|document| document.move_pages(&ids, before))?;
        self.pages_change(Vec::new())
    }

    #[wasm_bindgen(js_name = insertBlankPage)]
    pub fn insert_blank_page(&mut self, before: Option<String>, width: f64, height: f64) -> Result<JsValue, JsError> {
        let before = before.as_deref().map(page_id).transpose()?;
        self.organize(|document| document.insert_blank_page(before, (width, height)))?;
        self.pages_change(Vec::new())
    }

    #[wasm_bindgen(js_name = insertDocument)]
    pub fn insert_document(
        &mut self,
        bytes: Vec<u8>,
        password: &str,
        before: Option<String>,
    ) -> Result<JsValue, JsError> {
        let before = before.as_deref().map(page_id).transpose()?;
        let other = match Document::open(bytes, password) {
            Ok(other) => other,
            Err(error) if error.kind == ErrorKind::NeedsPassword => {
                return reply(&InsertReply::Locked { wrong_password: !password.is_empty() });
            }
            Err(error) => return Err(fail(error)),
        };
        let inserted = self.organize(|document| document.insert_document(&other, before))?;
        reply(&InsertReply::Inserted {
            pages: self.summaries()?,
            inserted: inserted.iter().map(ToString::to_string).collect(),
        })
    }

    #[wasm_bindgen(js_name = insertDocumentDetailed)]
    pub fn insert_document_detailed(
        &mut self,
        bytes: Vec<u8>,
        password: &str,
        before: Option<String>,
        section_title: Option<String>,
    ) -> Result<JsValue, JsError> {
        let before = before.as_deref().map(page_id).transpose()?;
        let other = match Document::open(bytes, password) {
            Ok(other) => other,
            Err(error) if error.kind == ErrorKind::NeedsPassword => {
                return reply(&InsertDetailedReply::Locked { wrong_password: !password.is_empty() });
            }
            Err(error) => return Err(fail(error)),
        };
        let has_signed_fields = other.has_signed_fields().unwrap_or(false);
        let has_piece_info = other.has_tintenfisch_piece_info();
        let (inserted, map) = self.organize(|document| {
            document.insert_document_with_options(&other, before, section_title.as_deref())
        })?;
        reply(&InsertDetailedReply::Inserted {
            pages: self.summaries()?,
            inserted: inserted.iter().map(ToString::to_string).collect(),
            page_map: map
                .into_iter()
                .map(|(from, to)| PageMapEntry { from: from.to_string(), to: to.to_string() })
                .collect(),
            has_signed_fields,
            has_piece_info,
        })
    }

    #[wasm_bindgen(js_name = extractPages)]
    pub fn extract_pages(&self, pages: Vec<String>) -> Result<Vec<u8>, JsError> {
        self.document()?.extract_pages(&page_ids(&pages)?).map_err(fail)
    }

    #[wasm_bindgen(js_name = extractMergedWithSections)]
    pub fn extract_merged_with_sections(&self, sections_value: JsValue, optimize: bool) -> Result<Vec<u8>, JsError> {
        let args: Vec<SectionExportArg> = serde_wasm_bindgen::from_value(sections_value)
            .map_err(|error| JsError::new(&error.to_string()))?;
        let mut parsed = Vec::with_capacity(args.len());
        for arg in args {
            parsed.push((arg.title, page_ids(&arg.page_ids)?));
        }
        self.document()?.extract_merged_with_sections(&parsed, optimize).map_err(fail)
    }

    /// Inspect an external PDF's metadata (lock status, signed fields, PieceInfo) without mutating
    /// the currently open document.
    #[wasm_bindgen(js_name = inspectPdfBytes)]
    pub fn inspect_pdf_bytes(&self, bytes: Vec<u8>, password: &str) -> Result<JsValue, JsError> {
        #[derive(serde::Serialize)]
        #[serde(tag = "status", rename_all = "camelCase")]
        enum InspectReply {
            #[serde(rename_all = "camelCase")]
            Locked {
                wrong_password: bool,
            },
            #[serde(rename_all = "camelCase")]
            Ready {
                page_count: usize,
                has_signed_fields: bool,
                piece_info_mismatch: bool,
                piece_info_last_modified: Option<String>,
                piece_info_blob_hashes: Vec<String>,
                has_piece_info: bool,
                history_json: Option<Vec<u8>>,
                original_pdf: Option<Vec<u8>>,
                blobs: Vec<InspectBlob>,
                page_ids: Vec<String>,
            },
        }
        #[derive(serde::Serialize)]
        #[serde(rename_all = "camelCase")]
        struct InspectBlob {
            hash: String,
            bytes: Vec<u8>,
        }

        let doc = match Document::open(bytes, password) {
            Ok(doc) => doc,
            Err(error) if error.kind == ErrorKind::NeedsPassword => {
                return reply(&InspectReply::Locked { wrong_password: !password.is_empty() });
            }
            Err(error) => return Err(fail(error)),
        };
        let pages = doc.view(&self.library).summaries().map_err(fail)?;
        let has_signed_fields = doc.has_signed_fields().unwrap_or(false);
        let meta = doc.read_piece_info_meta().ok().flatten();
        let (has_piece_info, piece_info_mismatch, piece_info_last_modified, piece_info_blob_hashes, history_json, original_pdf, blobs) =
            if let Some(meta) = meta {
                let fp = doc.visible_fingerprint().unwrap_or_default();
                let mismatch = !meta.fingerprint.is_empty() && fp != meta.fingerprint;
                let history_json = doc.read_piece_info_history().ok().flatten();
                let original_pdf = doc.read_piece_info_original().ok().flatten();
                let mut blobs = Vec::new();
                for hash in &meta.blob_hashes {
                    if let Ok(Some(bytes)) = doc.read_piece_info_blob(hash) {
                        blobs.push(InspectBlob { hash: hash.clone(), bytes });
                    }
                }
                (true, mismatch, Some(meta.last_modified), meta.blob_hashes, history_json, original_pdf, blobs)
            } else {
                (false, false, None, Vec::new(), None, None, Vec::new())
            };
        reply(&InspectReply::Ready {
            page_count: pages.len(),
            has_signed_fields,
            piece_info_mismatch,
            piece_info_last_modified,
            piece_info_blob_hashes,
            has_piece_info,
            history_json,
            original_pdf,
            blobs,
            page_ids: pages.iter().map(|p| p.id.to_string()).collect(),
        })
    }

    /// Build a standalone PDF from `bytes` (e.g., an exported section) with optional v1 PieceInfo attached.
    #[wasm_bindgen(js_name = attachPieceInfoToPdf)]
    pub fn attach_piece_info_to_pdf(
        &self,
        pdf_bytes: Vec<u8>,
        last_modified: &str,
        history_json: Vec<u8>,
        original_pdf: Vec<u8>,
        blobs_value: JsValue,
        optimize: bool,
    ) -> Result<Vec<u8>, JsError> {
        #[derive(Deserialize)]
        struct BlobArg {
            hash: String,
            bytes: Vec<u8>,
        }
        let mut doc = Document::open(pdf_bytes, "").map_err(fail)?;
        if doc.has_signed_fields().unwrap_or(false) {
            return doc.save(optimize).map_err(fail);
        }
        let blobs_arg: Vec<BlobArg> = serde_wasm_bindgen::from_value(blobs_value).unwrap_or_default();
        let fingerprint = doc.visible_fingerprint().map_err(fail)?;
        let payload = tintenfisch::document::PieceInfoPayload {
            last_modified: last_modified.to_string(),
            version: tintenfisch::document::PIECE_INFO_VERSION,
            fingerprint,
            history_json,
            original_pdf,
            blobs: blobs_arg
                .into_iter()
                .map(|b| tintenfisch::document::PieceInfoBlob { hash: b.hash, bytes: b.bytes })
                .collect(),
            sections_json: None,
            section_originals: Vec::new(),
        };
        doc.save_with_piece_info(optimize, &payload).map_err(fail)
    }
}

impl Engine {
    fn organize<T>(
        &mut self,
        operation: impl FnOnce(&mut Document) -> tintenfisch::error::Result<T>,
    ) -> Result<T, JsError> {
        self.draft = None;
        operation(self.document_mut()?).map_err(fail)
    }

    fn summaries(&self) -> Result<Vec<PageSummaryReply>, JsError> {
        let summaries = self.document()?.view(&self.library).summaries().map_err(fail)?;
        Ok(summaries.iter().map(PageSummaryReply::from).collect())
    }

    fn pages_change(&self, dirty_pages: Vec<String>) -> Result<JsValue, JsError> {
        reply(&PagesChange { pages: self.summaries()?, dirty_pages })
    }
}

fn page_ids(pages: &[String]) -> Result<Vec<PageId>, JsError> {
    pages.iter().map(|page| page_id(page)).collect()
}
