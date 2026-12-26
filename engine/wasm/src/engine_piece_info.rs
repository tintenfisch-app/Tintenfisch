use serde::Serialize;
use tintenfisch::document::{PIECE_INFO_VERSION, PieceInfoBlob, PieceInfoPayload, PieceInfoSectionOriginal};
use wasm_bindgen::prelude::*;

use crate::engine::Engine;
use crate::replies::{fail, reply};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PieceInfoMetaReply {
    last_modified: String,
    version: i64,
    fingerprint: String,
    blob_hashes: Vec<String>,
    has_sections: bool,
    section_ids: Vec<String>,
}

#[wasm_bindgen]
impl Engine {
    #[wasm_bindgen(js_name = hasSignedFields)]
    pub fn has_signed_fields(&self) -> Result<bool, JsError> {
        self.document()?.has_signed_fields().map_err(fail)
    }

    #[wasm_bindgen(js_name = visibleFingerprint)]
    pub fn visible_fingerprint(&self) -> Result<String, JsError> {
        self.document()?.visible_fingerprint().map_err(fail)
    }

    #[wasm_bindgen(js_name = saveWithoutPieceInfo)]
    pub fn save_without_piece_info(&mut self, optimize: bool) -> Result<Vec<u8>, JsError> {
        self.document_mut()?.save_without_piece_info(optimize).map_err(fail)
    }

    #[wasm_bindgen(js_name = beginPieceInfoSave)]
    pub fn begin_piece_info_save(
        &mut self,
        last_modified: &str,
        fingerprint: &str,
        history_json: Vec<u8>,
        original_pdf: Vec<u8>,
    ) {
        self.pending_piece_info = Some(PieceInfoPayload {
            last_modified: last_modified.to_string(),
            version: PIECE_INFO_VERSION,
            fingerprint: fingerprint.to_string(),
            history_json,
            original_pdf,
            blobs: Vec::new(),
            sections_json: None,
            section_originals: Vec::new(),
        });
    }

    #[wasm_bindgen(js_name = addPieceInfoBlob)]
    pub fn add_piece_info_blob(&mut self, hash: String, bytes: Vec<u8>) -> Result<(), JsError> {
        let pending = self
            .pending_piece_info
            .as_mut()
            .ok_or_else(|| JsError::new("no PieceInfo save is in progress"))?;
        pending.blobs.push(PieceInfoBlob { hash, bytes });
        Ok(())
    }

    #[wasm_bindgen(js_name = setPieceInfoSectionsJson)]
    pub fn set_piece_info_sections_json(&mut self, sections_json: Vec<u8>) -> Result<(), JsError> {
        let pending = self
            .pending_piece_info
            .as_mut()
            .ok_or_else(|| JsError::new("no PieceInfo save is in progress"))?;
        pending.sections_json = Some(sections_json);
        Ok(())
    }

    #[wasm_bindgen(js_name = addPieceInfoSectionOriginal)]
    pub fn add_piece_info_section_original(&mut self, id: String, bytes: Vec<u8>) -> Result<(), JsError> {
        let pending = self
            .pending_piece_info
            .as_mut()
            .ok_or_else(|| JsError::new("no PieceInfo save is in progress"))?;
        pending.section_originals.push(PieceInfoSectionOriginal { id, bytes });
        Ok(())
    }

    #[wasm_bindgen(js_name = finishPieceInfoSave)]
    pub fn finish_piece_info_save(&mut self, optimize: bool) -> Result<Vec<u8>, JsError> {
        let payload = self
            .pending_piece_info
            .take()
            .ok_or_else(|| JsError::new("no PieceInfo save is in progress"))?;
        self.document_mut()?.save_with_piece_info(optimize, &payload).map_err(fail)
    }

    #[wasm_bindgen(js_name = readPieceInfoMeta)]
    pub fn read_piece_info_meta(&self) -> Result<JsValue, JsError> {
        let meta = self.document()?.read_piece_info_meta().map_err(fail)?;
        let out = meta.map(|meta| PieceInfoMetaReply {
            last_modified: meta.last_modified,
            version: meta.version,
            fingerprint: meta.fingerprint,
            blob_hashes: meta.blob_hashes,
            has_sections: meta.has_sections,
            section_ids: meta.section_ids,
        });
        reply(&out)
    }

    #[wasm_bindgen(js_name = readPieceInfoHistory)]
    pub fn read_piece_info_history(&self) -> Result<Option<Vec<u8>>, JsError> {
        self.document()?.read_piece_info_history().map_err(fail)
    }

    #[wasm_bindgen(js_name = readPieceInfoOriginal)]
    pub fn read_piece_info_original(&self) -> Result<Option<Vec<u8>>, JsError> {
        self.document()?.read_piece_info_original().map_err(fail)
    }

    #[wasm_bindgen(js_name = readPieceInfoBlob)]
    pub fn read_piece_info_blob(&self, hash: &str) -> Result<Option<Vec<u8>>, JsError> {
        self.document()?.read_piece_info_blob(hash).map_err(fail)
    }

    #[wasm_bindgen(js_name = readPieceInfoSections)]
    pub fn read_piece_info_sections(&self) -> Result<Option<Vec<u8>>, JsError> {
        self.document()?.read_piece_info_sections().map_err(fail)
    }

    #[wasm_bindgen(js_name = readPieceInfoSectionOriginal)]
    pub fn read_piece_info_section_original(&self, id: &str) -> Result<Option<Vec<u8>>, JsError> {
        self.document()?.read_piece_info_section_original(id).map_err(fail)
    }
}
