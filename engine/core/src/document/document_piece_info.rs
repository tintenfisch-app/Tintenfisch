use std::collections::{HashMap, VecDeque};

use sha2::{Digest, Sha256};

use crate::document::Document;
use crate::error::{Error, Result};
use crate::file::filters::deflate;
use crate::forms::FieldKind;
use crate::save::FullRewriter;
use crate::store::{ObjectStore, Transaction};
use crate::syntax::{Dict, Name, ObjId, Object, Stream, decode_text, encode_text};

pub const PIECE_INFO_KEY: &str = "PieceInfo";
pub const TINTENFISCH_PIECE_KEY: &str = "Tintenfisch";
pub const PIECE_INFO_VERSION: i64 = 1;
pub const PIECE_INFO_MULTI_VERSION: i64 = 2;

#[derive(Clone, Debug, PartialEq)]
pub struct PieceInfoBlob {
    pub hash: String,
    pub bytes: Vec<u8>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct PieceInfoSectionOriginal {
    pub id: String,
    pub bytes: Vec<u8>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct PieceInfoMeta {
    pub last_modified: String,
    pub version: i64,
    pub fingerprint: String,
    pub blob_hashes: Vec<String>,
    pub has_sections: bool,
    pub section_ids: Vec<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct PieceInfoPayload {
    pub last_modified: String,
    pub version: i64,
    pub fingerprint: String,
    pub history_json: Vec<u8>,
    pub original_pdf: Vec<u8>,
    pub blobs: Vec<PieceInfoBlob>,
    pub sections_json: Option<Vec<u8>>,
    pub section_originals: Vec<PieceInfoSectionOriginal>,
}

fn is_already_compressed(data: &[u8]) -> bool {
    if data.len() >= 8 && data.starts_with(b"\x89PNG\r\n\x1a\n") {
        return true;
    }
    if data.len() >= 3 && data[0] == 0xff && data[1] == 0xd8 && data[2] == 0xff {
        return true;
    }
    if data.len() >= 12 && data.starts_with(b"RIFF") && &data[8..12] == b"WEBP" {
        return true;
    }
    if data.len() >= 12 && &data[4..8] == b"ftyp" {
        let brand = &data[8..12];
        if brand == b"avif" || brand == b"avis" || brand == b"mif1" || brand == b"msf1" {
            return true;
        }
    }
    false
}

fn make_stream(data: &[u8]) -> Result<Object> {
    if !is_already_compressed(data) {
        let compressed = deflate(data)?;
        if compressed.len() < data.len() {
            let mut dict = Dict::new();
            dict.insert("Filter", Object::Name(Name::from("FlateDecode")));
            dict.insert("Length", Object::Int(compressed.len() as i64));
            return Ok(Object::Stream(Stream { dict, raw: compressed.into() }));
        }
    }
    let mut dict = Dict::new();
    dict.insert("Length", Object::Int(data.len() as i64));
    Ok(Object::Stream(Stream { dict, raw: data.to_vec().into() }))
}

fn decode_stream_object(store: &ObjectStore, object: &Object, label: &str) -> Result<Vec<u8>> {
    let resolved = store.resolve(object)?;
    let stream = resolved.as_stream().ok_or_else(|| Error::new(format!("PieceInfo {label} is not a stream")))?;
    Ok(store.decode_stream(stream)?.data)
}

fn private_dict(store: &ObjectStore) -> Result<Option<(Dict, Dict)>> {
    let Some(root_ref) = store.trailer().get("Root").and_then(Object::as_reference) else {
        return Ok(None);
    };
    let catalog = store.object(root_ref)?;
    let Some(catalog_dict) = catalog.as_dict() else {
        return Ok(None);
    };
    let Some(piece_info_obj) = catalog_dict.get(PIECE_INFO_KEY) else {
        return Ok(None);
    };
    let piece_info = store.resolve(piece_info_obj)?;
    let Some(piece_info_dict) = piece_info.as_dict() else {
        return Ok(None);
    };
    let Some(app_obj) = piece_info_dict.get(TINTENFISCH_PIECE_KEY) else {
        return Ok(None);
    };
    let app = store.resolve(app_obj)?;
    let Some(app_dict) = app.as_dict() else {
        return Err(Error::new("PieceInfo /Tintenfisch entry is not a dictionary"));
    };
    let Some(private_obj) = app_dict.get("Private") else {
        return Err(Error::new("PieceInfo /Tintenfisch is missing /Private"));
    };
    let private = store.resolve(private_obj)?;
    let private_dict = private
        .as_dict()
        .cloned()
        .ok_or_else(|| Error::new("PieceInfo /Private entry is not a dictionary"))?;
    Ok(Some((app_dict.clone(), private_dict)))
}

fn write_store_full(store: &ObjectStore, encryption: Option<&crate::save::Encryption>) -> Result<Vec<u8>> {
    match encryption {
        Some(enc) => FullRewriter::new(store).encrypted(enc).write(),
        None => FullRewriter::new(store).write(),
    }
}

fn hash_object(
    hasher: &mut Sha256,
    object: &Object,
    store: &ObjectStore,
    catalog_id: Option<ObjId>,
    is_catalog: bool,
    ids: &mut HashMap<ObjId, u32>,
    queue: &mut VecDeque<ObjId>,
) -> Result<()> {
    match object {
        Object::Null => hasher.update([0]),
        Object::Bool(value) => hasher.update([1, u8::from(*value)]),
        Object::Int(value) => {
            hasher.update([2]);
            hasher.update(value.to_le_bytes());
        }
        Object::Real(value) => {
            hasher.update([3]);
            let normalized = if *value == 0.0 { 0.0 } else { *value };
            hasher.update(normalized.to_bits().to_le_bytes());
        }
        Object::String(bytes) => {
            hasher.update([4]);
            hasher.update((bytes.len() as u64).to_le_bytes());
            hasher.update(bytes);
        }
        Object::Name(name) => {
            hasher.update([5]);
            hasher.update((name.as_bytes().len() as u64).to_le_bytes());
            hasher.update(name.as_bytes());
        }
        Object::Array(items) => {
            hasher.update([6]);
            hasher.update((items.len() as u64).to_le_bytes());
            for item in items {
                hash_object(hasher, item, store, catalog_id, false, ids, queue)?;
            }
        }
        Object::Dict(dict) => {
            hasher.update([7]);
            hash_dict(hasher, dict, store, catalog_id, is_catalog, false, ids, queue)?;
        }
        Object::Stream(stream) => {
            hasher.update([8]);
            hash_dict(hasher, &stream.dict, store, catalog_id, false, true, ids, queue)?;
            hasher.update((stream.raw.len() as u64).to_le_bytes());
            hasher.update(&stream.raw);
        }
        Object::Ref(target) => {
            hasher.update([9]);
            let next = ids.len() as u32;
            let local = *ids.entry(*target).or_insert_with(|| {
                queue.push_back(*target);
                next
            });
            hasher.update(local.to_le_bytes());
        }
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn hash_dict(
    hasher: &mut Sha256,
    dict: &Dict,
    store: &ObjectStore,
    catalog_id: Option<ObjId>,
    is_catalog: bool,
    is_stream_dict: bool,
    ids: &mut HashMap<ObjId, u32>,
    queue: &mut VecDeque<ObjId>,
) -> Result<()> {
    let mut entries: Vec<(&Name, &Object)> = dict
        .iter()
        .filter(|(key, _)| !(is_stream_dict && key.is("Length")))
        .collect();
    entries.sort_by(|(left, _), (right, _)| left.as_bytes().cmp(right.as_bytes()));

    let mut filtered_piece_info: Option<Dict> = None;
    let mut effective_count = 0u64;
    for (key, value) in &entries {
        if is_catalog && key.is(PIECE_INFO_KEY) {
            if let Ok(resolved) = store.resolve(value)
                && let Some(pi_dict) = resolved.as_dict()
            {
                let mut copy = pi_dict.clone();
                copy.remove(TINTENFISCH_PIECE_KEY);
                if copy.is_empty() {
                    continue;
                }
                filtered_piece_info = Some(copy);
            }
        }
        effective_count += 1;
    }

    hasher.update(effective_count.to_le_bytes());
    for (key, value) in entries {
        if is_catalog && key.is(PIECE_INFO_KEY) {
            if let Some(ref copy) = filtered_piece_info {
                hasher.update((key.as_bytes().len() as u64).to_le_bytes());
                hasher.update(key.as_bytes());
                hasher.update([7]);
                hash_dict(hasher, copy, store, catalog_id, false, false, ids, queue)?;
            }
            continue;
        }
        hasher.update((key.as_bytes().len() as u64).to_le_bytes());
        hasher.update(key.as_bytes());
        hash_object(hasher, value, store, catalog_id, false, ids, queue)?;
    }
    Ok(())
}

fn attach_piece_info(transaction: &mut Transaction, payload: &PieceInfoPayload) -> Result<()> {
    let root_id = transaction
        .store()
        .trailer()
        .get("Root")
        .and_then(Object::as_reference)
        .ok_or_else(|| Error::new("document has no catalog root"))?;
    let mut catalog = transaction
        .object(root_id)?
        .as_dict()
        .cloned()
        .ok_or_else(|| Error::new("catalog is not a dictionary"))?;

    let history_ref = transaction.allocate(make_stream(&payload.history_json)?);
    let original_ref = transaction.allocate(make_stream(&payload.original_pdf)?);

    let mut blobs_dict = Dict::new();
    let mut sorted_blobs: Vec<&PieceInfoBlob> = payload.blobs.iter().collect();
    sorted_blobs.sort_by(|left, right| left.hash.cmp(&right.hash));
    for blob in sorted_blobs {
        let blob_ref = transaction.allocate(make_stream(&blob.bytes)?);
        blobs_dict.insert(Name::from(blob.hash.as_str()), Object::Ref(blob_ref));
    }

    let has_multi = payload.sections_json.is_some();
    let version = if has_multi { PIECE_INFO_MULTI_VERSION } else { payload.version };

    let mut private = Dict::new();
    private.insert("Version", Object::Int(version));
    private.insert("Fingerprint", Object::String(encode_text(&payload.fingerprint)));
    private.insert("History", Object::Ref(history_ref));
    private.insert("Original", Object::Ref(original_ref));
    private.insert("Blobs", Object::Dict(blobs_dict));

    if let Some(sections_json) = &payload.sections_json {
        let sections_ref = transaction.allocate(make_stream(sections_json)?);
        private.insert("Sections", Object::Ref(sections_ref));
    }
    if !payload.section_originals.is_empty() {
        let mut originals_dict = Dict::new();
        let mut sorted_originals: Vec<&PieceInfoSectionOriginal> = payload.section_originals.iter().collect();
        sorted_originals.sort_by(|left, right| left.id.cmp(&right.id));
        for entry in sorted_originals {
            let orig_ref = transaction.allocate(make_stream(&entry.bytes)?);
            originals_dict.insert(Name::from(entry.id.as_str()), Object::Ref(orig_ref));
        }
        private.insert("SectionOriginals", Object::Dict(originals_dict));
    }

    let mut app_dict = Dict::new();
    app_dict.insert("LastModified", Object::String(encode_text(&payload.last_modified)));
    app_dict.insert("Private", Object::Dict(private));

    let mut piece_info = match catalog.get(PIECE_INFO_KEY) {
        Some(existing) => transaction.resolve(existing)?.as_dict().cloned().unwrap_or_default(),
        None => Dict::new(),
    };
    piece_info.insert(TINTENFISCH_PIECE_KEY, Object::Dict(app_dict));
    catalog.insert(PIECE_INFO_KEY, Object::Dict(piece_info));
    transaction.put(root_id, Object::Dict(catalog))?;
    Ok(())
}

fn remove_piece_info(transaction: &mut Transaction) -> Result<()> {
    let root_id = transaction
        .store()
        .trailer()
        .get("Root")
        .and_then(Object::as_reference)
        .ok_or_else(|| Error::new("document has no catalog root"))?;
    let mut catalog = transaction
        .object(root_id)?
        .as_dict()
        .cloned()
        .ok_or_else(|| Error::new("catalog is not a dictionary"))?;
    let Some(existing) = catalog.get(PIECE_INFO_KEY).cloned() else {
        return Ok(());
    };
    let mut piece_info = transaction.resolve(&existing)?.as_dict().cloned().unwrap_or_default();
    if piece_info.remove(TINTENFISCH_PIECE_KEY).is_none() {
        return Ok(());
    }
    if piece_info.is_empty() {
        catalog.remove(PIECE_INFO_KEY);
    } else {
        catalog.insert(PIECE_INFO_KEY, Object::Dict(piece_info));
    }
    transaction.put(root_id, Object::Dict(catalog))?;
    Ok(())
}

impl Document {
    pub fn has_signed_fields(&self) -> Result<bool> {
        for field in self.fields()? {
            if field.kind != FieldKind::Signature {
                continue;
            }
            if let Some(dict) = self.store.object(field.id)?.as_dict()
                && dict.get("V").is_some()
            {
                return Ok(true);
            }
        }
        Ok(false)
    }

    pub fn has_tintenfisch_piece_info(&self) -> bool {
        matches!(private_dict(&self.store), Ok(Some(_)))
    }

    pub fn visible_fingerprint(&self) -> Result<String> {
        let mut hasher = Sha256::new();
        let trailer = self.store.trailer();
        let catalog_id = trailer.get("Root").and_then(Object::as_reference);
        let mut ids: HashMap<ObjId, u32> = HashMap::new();
        let mut queue: VecDeque<ObjId> = VecDeque::new();
        for key in ["Root", "Info"] {
            if let Some(id) = trailer.get(key).and_then(Object::as_reference) {
                hasher.update(key.as_bytes());
                let next = ids.len() as u32;
                let local = *ids.entry(id).or_insert_with(|| {
                    queue.push_back(id);
                    next
                });
                hasher.update(local.to_le_bytes());
            }
        }
        while let Some(id) = queue.pop_front() {
            let local = ids[&id];
            hasher.update(local.to_le_bytes());
            let object = self.store.object(id)?;
            let is_catalog = catalog_id == Some(id);
            hash_object(&mut hasher, &object, &self.store, catalog_id, is_catalog, &mut ids, &mut queue)?;
        }
        let digest = hasher.finalize();
        Ok(digest.iter().map(|byte| format!("{byte:02x}")).collect())
    }

    pub fn save_with_piece_info(&mut self, optimize: bool, payload: &PieceInfoPayload) -> Result<Vec<u8>> {
        if self.has_signed_fields()? {
            return self.save(optimize);
        }
        let encryption = self.encryption.clone();
        self.store
            .trial(|transaction| attach_piece_info(transaction, payload), |store| write_store_full(store, encryption.as_ref()))?
    }

    pub fn save_without_piece_info(&mut self, optimize: bool) -> Result<Vec<u8>> {
        if !self.has_tintenfisch_piece_info() {
            return self.save(optimize);
        }
        if self.has_signed_fields()? {
            return self.save(optimize);
        }
        let encryption = self.encryption.clone();
        self.store
            .trial(remove_piece_info, |store| write_store_full(store, encryption.as_ref()))?
    }

    pub fn read_piece_info_meta(&self) -> Result<Option<PieceInfoMeta>> {
        let Some((app_dict, private)) = private_dict(&self.store)? else {
            return Ok(None);
        };
        let last_modified =
            app_dict.get("LastModified").and_then(Object::as_string).map(decode_text).unwrap_or_default();
        let version = private.get("Version").and_then(Object::as_int).unwrap_or(0);
        if version != PIECE_INFO_VERSION && version != PIECE_INFO_MULTI_VERSION {
            return Err(Error::new(format!("unsupported PieceInfo version {version}")));
        }
        let fingerprint =
            private.get("Fingerprint").and_then(Object::as_string).map(decode_text).unwrap_or_default();
        let mut blob_hashes = Vec::new();
        if let Some(blobs_obj) = private.get("Blobs") {
            let resolved = self.store.resolve(blobs_obj)?;
            if let Some(blobs_dict) = resolved.as_dict() {
                for (name, _) in blobs_dict.iter() {
                    blob_hashes.push(String::from_utf8_lossy(name.as_bytes()).into_owned());
                }
            }
        }
        blob_hashes.sort();
        let has_sections = private.get("Sections").is_some();
        let mut section_ids = Vec::new();
        if let Some(originals_obj) = private.get("SectionOriginals") {
            let resolved = self.store.resolve(originals_obj)?;
            if let Some(originals_dict) = resolved.as_dict() {
                for (name, _) in originals_dict.iter() {
                    section_ids.push(String::from_utf8_lossy(name.as_bytes()).into_owned());
                }
            }
        }
        section_ids.sort();
        Ok(Some(PieceInfoMeta { last_modified, version, fingerprint, blob_hashes, has_sections, section_ids }))
    }

    pub fn read_piece_info_sections(&self) -> Result<Option<Vec<u8>>> {
        let Some((_, private)) = private_dict(&self.store)? else {
            return Ok(None);
        };
        let Some(sections) = private.get("Sections") else {
            return Ok(None);
        };
        Ok(Some(decode_stream_object(&self.store, sections, "/Sections")?))
    }

    pub fn read_piece_info_section_original(&self, section_id: &str) -> Result<Option<Vec<u8>>> {
        let Some((_, private)) = private_dict(&self.store)? else {
            return Ok(None);
        };
        let Some(originals_obj) = private.get("SectionOriginals") else {
            return Ok(None);
        };
        let resolved = self.store.resolve(originals_obj)?;
        let Some(originals_dict) = resolved.as_dict() else {
            return Ok(None);
        };
        let Some(orig_obj) = originals_dict.get(section_id) else {
            return Ok(None);
        };
        Ok(Some(decode_stream_object(&self.store, orig_obj, section_id)?))
    }

    pub fn read_piece_info_history(&self) -> Result<Option<Vec<u8>>> {
        let Some((_, private)) = private_dict(&self.store)? else {
            return Ok(None);
        };
        let Some(history) = private.get("History") else {
            return Err(Error::new("PieceInfo /Private is missing /History"));
        };
        Ok(Some(decode_stream_object(&self.store, history, "/History")?))
    }

    pub fn read_piece_info_original(&self) -> Result<Option<Vec<u8>>> {
        let Some((_, private)) = private_dict(&self.store)? else {
            return Ok(None);
        };
        let Some(original) = private.get("Original") else {
            return Err(Error::new("PieceInfo /Private is missing /Original"));
        };
        Ok(Some(decode_stream_object(&self.store, original, "/Original")?))
    }

    pub fn read_piece_info_blob(&self, hash: &str) -> Result<Option<Vec<u8>>> {
        let Some((_, private)) = private_dict(&self.store)? else {
            return Ok(None);
        };
        let Some(blobs_obj) = private.get("Blobs") else {
            return Ok(None);
        };
        let resolved = self.store.resolve(blobs_obj)?;
        let Some(blobs_dict) = resolved.as_dict() else {
            return Ok(None);
        };
        let Some(blob_obj) = blobs_dict.get(hash) else {
            return Ok(None);
        };
        Ok(Some(decode_stream_object(&self.store, blob_obj, hash)?))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::organize::blank_document;
    use crate::pages::PageTree;

    fn sample_doc() -> Document {
        let mut doc = Document::open(blank_document(), "").unwrap();
        doc.insert_blank_page(None, (612.0, 792.0)).unwrap();
        let saved = doc.save(false).unwrap();
        Document::open(saved, "").unwrap()
    }

    #[test]
    fn embeds_reads_and_strips_piece_info_without_affecting_fingerprint_or_history() {
        let mut doc = sample_doc();
        let before_rev = doc.revision();
        let base_fp = doc.visible_fingerprint().unwrap();
        let original = doc.save(false).unwrap();
        let payload = PieceInfoPayload {
            last_modified: "D:20261226123000Z".to_string(),
            version: PIECE_INFO_VERSION,
            fingerprint: base_fp.clone(),
            history_json: br#"{"version":2,"headId":null,"branches":{},"nodes":{},"fonts":[]}"#.to_vec(),
            original_pdf: original.clone(),
            blobs: vec![PieceInfoBlob { hash: "deadbeef".to_string(), bytes: vec![1, 2, 3, 4, 5] }],
            sections_json: None,
            section_originals: Vec::new(),
        };

        let embedded_bytes = doc.save_with_piece_info(false, &payload).unwrap();
        // Live document stays untouched (no undo entry, no revision bump).
        assert_eq!(doc.revision(), before_rev);
        assert!(!doc.store.can_undo());
        assert!(!doc.has_tintenfisch_piece_info());

        // Reopened PDF contains full recoverable PieceInfo and identical visible fingerprint.
        let mut reopened = Document::open(embedded_bytes, "").unwrap();
        assert!(reopened.has_tintenfisch_piece_info());
        assert_eq!(reopened.visible_fingerprint().unwrap(), base_fp);

        let meta = reopened.read_piece_info_meta().unwrap().unwrap();
        assert_eq!(meta.version, PIECE_INFO_VERSION);
        assert_eq!(meta.fingerprint, base_fp);
        assert_eq!(meta.blob_hashes, vec!["deadbeef"]);
        assert_eq!(reopened.read_piece_info_history().unwrap().unwrap(), payload.history_json);
        assert_eq!(reopened.read_piece_info_original().unwrap().unwrap(), original);
        assert_eq!(reopened.read_piece_info_blob("deadbeef").unwrap().unwrap(), vec![1, 2, 3, 4, 5]);
        assert!(reopened.read_piece_info_blob("missing").unwrap().is_none());

        // Stripping produces a clean PDF with no PieceInfo and unchanged visible fingerprint.
        let clean_bytes = reopened.save_without_piece_info(false).unwrap();
        let clean = Document::open(clean_bytes.clone(), "").unwrap();
        assert!(!clean.has_tintenfisch_piece_info());
        assert_eq!(clean.visible_fingerprint().unwrap(), base_fp);
        assert!(!clean_bytes.windows(11).any(|w| w == b"Tintenfisch"));
    }

    #[test]
    fn preserves_other_apps_piece_info_entries_on_embed_and_strip() {
        let mut doc = sample_doc();
        let root_id = doc.store.trailer().get("Root").and_then(Object::as_reference).unwrap();
        doc.store
            .transact("Add foreign PieceInfo", "", |tx| {
                let mut catalog = tx.object(root_id)?.as_dict().cloned().unwrap();
                let mut pi = Dict::new();
                let mut other = Dict::new();
                other.insert("LastModified", Object::String(encode_text("D:20200101")));
                pi.insert("OtherApp", Object::Dict(other));
                catalog.insert(PIECE_INFO_KEY, Object::Dict(pi));
                tx.put(root_id, Object::Dict(catalog))
            })
            .unwrap();
        let fp_with_other = doc.visible_fingerprint().unwrap();
        let payload = PieceInfoPayload {
            last_modified: "D:20261226123000Z".to_string(),
            version: PIECE_INFO_VERSION,
            fingerprint: fp_with_other.clone(),
            history_json: b"{}".to_vec(),
            original_pdf: doc.save(false).unwrap(),
            blobs: Vec::new(),
            sections_json: None,
            section_originals: Vec::new(),
        };
        let embedded = doc.save_with_piece_info(false, &payload).unwrap();
        let mut reopened = Document::open(embedded, "").unwrap();
        assert_eq!(reopened.visible_fingerprint().unwrap(), fp_with_other);
        let clean_bytes = reopened.save_without_piece_info(false).unwrap();
        let clean = Document::open(clean_bytes, "").unwrap();
        assert!(!clean.has_tintenfisch_piece_info());
        let catalog = clean.store.object(clean.store.trailer().get("Root").unwrap().as_reference().unwrap()).unwrap();
        let pi = catalog.as_dict().unwrap().get(PIECE_INFO_KEY).unwrap().as_dict().unwrap();
        assert!(pi.contains("OtherApp"));
        assert!(!pi.contains(TINTENFISCH_PIECE_KEY));
    }

    #[test]
    fn visible_fingerprint_changes_when_a_page_is_modified() {
        let mut doc = sample_doc();
        let before = doc.visible_fingerprint().unwrap();
        let page = PageTree::new(doc.store()).pages().unwrap()[0].id;
        doc.rotate_pages(&[page], 1).unwrap();
        let after = doc.visible_fingerprint().unwrap();
        assert_ne!(before, after);
    }

    #[test]
    fn piece_info_v2_round_trips_sections_and_validates_version() {
        let mut doc = sample_doc();
        let fp = doc.visible_fingerprint().unwrap();
        let original = doc.save(false).unwrap();
        let sections_json = br#"[{"id":"s1","name":"a.pdf"}]"#.to_vec();
        let png_blob = b"\x89PNG\r\n\x1a\nfake-png-data".to_vec();
        let payload = PieceInfoPayload {
            last_modified: "D:20261226123000Z".to_string(),
            version: PIECE_INFO_VERSION,
            fingerprint: fp.clone(),
            history_json: br#"{"version":2}"#.to_vec(),
            original_pdf: original.clone(),
            blobs: vec![PieceInfoBlob { hash: "pnghash".to_string(), bytes: png_blob.clone() }],
            sections_json: Some(sections_json.clone()),
            section_originals: vec![PieceInfoSectionOriginal { id: "s1".to_string(), bytes: original.clone() }],
        };
        let embedded = doc.save_with_piece_info(false, &payload).unwrap();
        let reopened = Document::open(embedded, "").unwrap();
        let meta = reopened.read_piece_info_meta().unwrap().unwrap();
        assert_eq!(meta.version, PIECE_INFO_MULTI_VERSION);
        assert!(meta.has_sections);
        assert_eq!(meta.section_ids, vec!["s1"]);
        assert_eq!(reopened.read_piece_info_sections().unwrap().unwrap(), sections_json);
        assert_eq!(reopened.read_piece_info_section_original("s1").unwrap().unwrap(), original);
        assert_eq!(reopened.read_piece_info_blob("pnghash").unwrap().unwrap(), png_blob);

        // Unsupported version fails cleanly.
        let mut bad_doc = sample_doc();
        let bad_payload = PieceInfoPayload {
            last_modified: "D:20261226123000Z".to_string(),
            version: 99,
            fingerprint: bad_doc.visible_fingerprint().unwrap(),
            history_json: b"{}".to_vec(),
            original_pdf: original,
            blobs: Vec::new(),
            sections_json: None,
            section_originals: Vec::new(),
        };
        let bad_bytes = bad_doc.save_with_piece_info(false, &bad_payload).unwrap();
        let bad_reopened = Document::open(bad_bytes, "").unwrap();
        assert!(bad_reopened.read_piece_info_meta().is_err());
    }

    #[test]
    fn merge_outline_and_acroform_preserve_bookmarks_and_disambiguate_fields() {
        let lib = crate::fonts::FontLibrary::new();
        let mut doc_a = Document::open(blank_document(), "").unwrap();
        let pa = doc_a.insert_blank_page(None, (612.0, 792.0)).unwrap();
        doc_a
            .add_bookmark(
                None,
                0,
                "Alpha Chapter",
                Some(&crate::navigation::Target::Page { page: pa, top: None }),
            )
            .unwrap();
        doc_a
            .add_field(
                pa,
                &crate::forms::NewField {
                    kind: crate::forms::NewFieldKind::Text { multiline: false },
                    name: "full_name".to_string(),
                    rect: crate::geometry::Rect::new(50.0, 50.0, 200.0, 75.0),
                },
                &lib,
            )
            .unwrap();

        let mut doc_b = Document::open(blank_document(), "").unwrap();
        let pb = doc_b.insert_blank_page(None, (612.0, 792.0)).unwrap();
        doc_b
            .add_bookmark(
                None,
                0,
                "Beta Chapter",
                Some(&crate::navigation::Target::Page { page: pb, top: None }),
            )
            .unwrap();
        doc_b
            .add_field(
                pb,
                &crate::forms::NewField {
                    kind: crate::forms::NewFieldKind::Text { multiline: false },
                    name: "full_name".to_string(),
                    rect: crate::geometry::Rect::new(50.0, 100.0, 200.0, 125.0),
                },
                &lib,
            )
            .unwrap();

        let (inserted, map) = doc_a.insert_document_with_options(&doc_b, None, Some("beta.pdf")).unwrap();
        assert_eq!(inserted.len(), 1);
        assert_eq!(map.len(), 1);
        assert_eq!(map[0].0, pb);
        assert_eq!(map[0].1, inserted[0]);

        let outline = doc_a.outline().unwrap();
        assert_eq!(outline.len(), 2);
        assert_eq!(outline[0].title, "Alpha Chapter");
        assert_eq!(outline[1].title, "beta.pdf");
        assert_eq!(outline[1].children.len(), 1);
        assert_eq!(outline[1].children[0].title, "Beta Chapter");
        assert_eq!(
            outline[1].children[0].target,
            Some(crate::navigation::Target::Page { page: inserted[0], top: None })
        );

        let fields = doc_a.fields().unwrap();
        assert_eq!(fields.len(), 2);
        let names: Vec<String> = fields.into_iter().map(|f| f.name).collect();
        assert!(names.contains(&"full_name".to_string()));
        assert!(names.contains(&"full_name_2".to_string()));

        // Export merged PDF with section wrapper bookmarks
        let merged_bytes = doc_a
            .extract_merged_with_sections(
                &[("alpha.pdf".to_string(), vec![pa]), ("beta.pdf".to_string(), inserted.clone())],
                false,
            )
            .unwrap();
        let merged = Document::open(merged_bytes, "").unwrap();
        let merged_outline = merged.outline().unwrap();
        assert_eq!(merged_outline.len(), 2);
        assert_eq!(merged_outline[0].title, "alpha");
        assert_eq!(merged_outline[1].title, "beta");
        assert_eq!(merged.fields().unwrap().len(), 2);
    }
}
