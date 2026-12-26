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

#[derive(Clone, Debug, PartialEq)]
pub struct PieceInfoBlob {
    pub hash: String,
    pub bytes: Vec<u8>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct PieceInfoMeta {
    pub last_modified: String,
    pub version: i64,
    pub fingerprint: String,
    pub blob_hashes: Vec<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct PieceInfoPayload {
    pub last_modified: String,
    pub version: i64,
    pub fingerprint: String,
    pub history_json: Vec<u8>,
    pub original_pdf: Vec<u8>,
    pub blobs: Vec<PieceInfoBlob>,
}

fn make_flate_stream(data: &[u8]) -> Result<Object> {
    let compressed = deflate(data)?;
    let mut dict = Dict::new();
    dict.insert("Filter", Object::Name(Name::from("FlateDecode")));
    dict.insert("Length", Object::Int(compressed.len() as i64));
    Ok(Object::Stream(Stream { dict, raw: compressed.into() }))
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

    let history_ref = transaction.allocate(make_flate_stream(&payload.history_json)?);
    let original_ref = transaction.allocate(make_flate_stream(&payload.original_pdf)?);

    let mut blobs_dict = Dict::new();
    let mut sorted_blobs: Vec<&PieceInfoBlob> = payload.blobs.iter().collect();
    sorted_blobs.sort_by(|left, right| left.hash.cmp(&right.hash));
    for blob in sorted_blobs {
        let blob_ref = transaction.allocate(make_flate_stream(&blob.bytes)?);
        blobs_dict.insert(Name::from(blob.hash.as_str()), Object::Ref(blob_ref));
    }

    let mut private = Dict::new();
    private.insert("Version", Object::Int(payload.version));
    private.insert("Fingerprint", Object::String(encode_text(&payload.fingerprint)));
    private.insert("History", Object::Ref(history_ref));
    private.insert("Original", Object::Ref(original_ref));
    private.insert("Blobs", Object::Dict(blobs_dict));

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
        Ok(Some(PieceInfoMeta { last_modified, version, fingerprint, blob_hashes }))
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
}
