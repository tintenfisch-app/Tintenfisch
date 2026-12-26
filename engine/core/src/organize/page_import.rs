use std::collections::{HashMap, HashSet};

use crate::error::Result;
use crate::navigation::{OutlineItem, OutlineTree, Target};
use crate::pages::{Page, PageId, PageTree};
use crate::store::{ObjectStore, Transaction};
use crate::syntax::{Dict, Name, ObjId, Object, Stream, decode_text, encode_text};

pub struct PageImporter<'s> {
    source: &'s ObjectStore,
    copies: HashMap<ObjId, ObjId>,
    page_map: HashMap<ObjId, ObjId>,
    tree_nodes: HashSet<ObjId>,
    left_behind: HashSet<ObjId>,
    pending: Vec<(ObjId, ObjId)>,
    root: ObjId,
}

impl<'s> PageImporter<'s> {
    pub fn new(source: &'s ObjectStore, root: ObjId) -> Self {
        Self {
            source,
            copies: HashMap::new(),
            page_map: HashMap::new(),
            tree_nodes: HashSet::new(),
            left_behind: HashSet::new(),
            pending: Vec::new(),
            root,
        }
    }

    pub fn page_map(&self) -> &HashMap<ObjId, ObjId> {
        &self.page_map
    }

    pub fn import(&mut self, transaction: &mut Transaction, pages: &[Page]) -> Result<Vec<ObjId>> {
        let tree = PageTree::new(self.source);
        self.tree_nodes = tree.node_ids()?;
        self.left_behind = tree.pages()?.iter().map(|page| page.id.0).collect();
        let ids: Vec<ObjId> = pages
            .iter()
            .map(|page| {
                let target = self.reserve(transaction, page.id.0);
                self.page_map.insert(page.id.0, target);
                target
            })
            .collect();
        for (page, &id) in pages.iter().zip(&ids) {
            let original = self.source.object(page.id.0)?;
            let mut dict = original.as_dict().cloned().unwrap_or_default();
            dict.insert("Resources", Object::Dict(page.resources.clone()));
            dict.insert("MediaBox", page.media_box.to_object());
            match page.crop_box {
                Some(crop_box) => dict.insert("CropBox", crop_box.to_object()),
                None => {
                    dict.remove("CropBox");
                }
            }
            dict.insert("Rotate", Object::Int(page.rotate as i64));
            dict.remove("Parent");
            let mut copied = self.copy_dict(transaction, &dict);
            copied.insert("Parent", Object::Ref(self.root));
            transaction.put(id, Object::Dict(copied))?;
        }
        while let Some((source, target)) = self.pending.pop() {
            let object = self.source.object(source)?;
            let copied = self.copy(transaction, &object);
            transaction.put(target, copied)?;
        }
        Ok(ids)
    }

    /// Merge source bookmarks pointing to imported pages (or URIs) into the target outline.
    /// When `section_title` is provided, imported items are nested under a new top-level bookmark
    /// targeting `section_first_page` (target `ObjId`).
    pub fn merge_outline(
        &mut self,
        transaction: &mut Transaction,
        section_title: Option<&str>,
        section_first_page: Option<ObjId>,
    ) -> Result<()> {
        let source_items = OutlineTree::load(self.source)?.items(self.source)?;
        let filtered = filter_outline_items(&source_items, &self.page_map);
        if filtered.is_empty() && section_title.is_none() {
            return Ok(());
        }
        let mut target_tree = OutlineTree::load(transaction.store())?;
        let top_count = target_tree.items(transaction.store())?.len();

        if let Some(title) = section_title {
            let mut dict: Dict = [(Name::from("Title"), Object::String(encode_text(title)))].into_iter().collect();
            if let Some(first) = section_first_page {
                Target::Page { page: PageId(first), top: None }.write(&mut dict);
            }
            if !filtered.is_empty() {
                dict.insert("Count", Object::Int(filtered.len() as i64));
            }
            let wrapper_id = transaction.allocate(Object::Dict(dict.clone()));
            target_tree.insert(None, top_count, wrapper_id, dict)?;
            for (index, item) in filtered.iter().enumerate() {
                insert_outline_subtree(transaction, &mut target_tree, Some(wrapper_id), index, item)?;
            }
        } else {
            for (index, item) in filtered.iter().enumerate() {
                insert_outline_subtree(transaction, &mut target_tree, None, top_count + index, item)?;
            }
        }
        target_tree.write(transaction)
    }

    /// Merge AcroForm fields from the source catalog whose widgets were imported into the target.
    /// Auto-renames colliding top-level field names (`name_2`, `name_3`, ...).
    pub fn merge_acro_form(&mut self, transaction: &mut Transaction) -> Result<()> {
        let Some(src_root) = self.source.trailer().get("Root").and_then(Object::as_reference) else {
            return Ok(());
        };
        let src_catalog = self.source.object(src_root)?;
        let Some(src_form_obj) = src_catalog.as_dict().and_then(|d| d.get("AcroForm")) else {
            return Ok(());
        };
        let src_form = match self.source.resolve(src_form_obj)?.as_dict().cloned() {
            Some(dict) => dict,
            None => return Ok(()),
        };
        let src_fields = match src_form.get("Fields") {
            Some(fields) => self
                .source
                .resolve(fields)?
                .as_array()
                .unwrap_or_default()
                .iter()
                .filter_map(Object::as_reference)
                .collect::<Vec<_>>(),
            None => Vec::new(),
        };
        if src_fields.is_empty() {
            return Ok(());
        }

        // Collect existing target AcroForm dict and top-level field names.
        let Some(dst_root) = transaction.store().trailer().get("Root").and_then(Object::as_reference) else {
            return Ok(());
        };
        let mut dst_catalog = transaction.object(dst_root)?.as_dict().cloned().unwrap_or_default();
        let (dst_form_ref, mut dst_form) = match dst_catalog.get("AcroForm").cloned() {
            Some(Object::Ref(id)) => (Some(id), transaction.object(id)?.as_dict().cloned().unwrap_or_default()),
            Some(Object::Dict(dict)) => (None, dict),
            _ => (None, Dict::new()),
        };
        let mut dst_fields: Vec<Object> = match dst_form.get("Fields") {
            Some(fields) => transaction.resolve(fields)?.as_array().map(<[Object]>::to_vec).unwrap_or_default(),
            None => Vec::new(),
        };
        let mut used_names = HashSet::new();
        for field in &dst_fields {
            if let Ok(resolved) = transaction.resolve(field)
                && let Some(name) = resolved.as_dict().and_then(|d| d.get("T")).and_then(Object::as_string)
            {
                used_names.insert(decode_text(name));
            }
        }

        let mut added = false;
        let mut visited = HashSet::new();
        for src_id in src_fields {
            if let Some(target_id) =
                self.import_field_node(transaction, src_id, None, &mut used_names, &mut visited, true)?
            {
                dst_fields.push(Object::Ref(target_id));
                added = true;
            }
        }

        // Flush any newly queued indirect objects (fonts, appearances, etc.).
        while let Some((source, target)) = self.pending.pop() {
            let object = self.source.object(source)?;
            let copied = self.copy(transaction, &object);
            transaction.put(target, copied)?;
        }

        if !added {
            return Ok(());
        }

        dst_form.insert("Fields", Object::Array(dst_fields));
        if src_form.get("NeedAppearances").and_then(Object::as_bool) == Some(true) {
            dst_form.insert("NeedAppearances", Object::Bool(true));
        }
        if let Some(src_dr) = src_form.get("DR") {
            if dst_form.get("DR").is_none() {
                let copied_dr = self.copy(transaction, src_dr);
                dst_form.insert("DR", copied_dr);
                while let Some((source, target)) = self.pending.pop() {
                    let object = self.source.object(source)?;
                    let copied = self.copy(transaction, &object);
                    transaction.put(target, copied)?;
                }
            }
        }
        if dst_form.get("DA").is_none()
            && let Some(src_da) = src_form.get("DA")
        {
            dst_form.insert("DA", src_da.clone());
        }

        match dst_form_ref {
            Some(id) => transaction.put(id, Object::Dict(dst_form))?,
            None => {
                dst_catalog.insert("AcroForm", Object::Dict(dst_form));
                transaction.put(dst_root, Object::Dict(dst_catalog))?;
            }
        }
        Ok(())
    }

    fn import_field_node(
        &mut self,
        transaction: &mut Transaction,
        src_id: ObjId,
        parent_target: Option<ObjId>,
        used_names: &mut HashSet<String>,
        visited: &mut HashSet<ObjId>,
        is_top_level: bool,
    ) -> Result<Option<ObjId>> {
        if !visited.insert(src_id) {
            return Ok(None);
        }
        let src_obj = self.source.object(src_id)?;
        let Some(src_dict) = src_obj.as_dict() else {
            return Ok(None);
        };

        let is_widget = src_dict.name("Subtype").is_some_and(|s| s.is("Widget"));
        let already_copied = self.copies.get(&src_id).copied();

        // Recursively keep only kids whose subtree contains imported widgets.
        let mut kept_kids = Vec::new();
        if let Some(kids_obj) = src_dict.get("Kids")
            && let Ok(resolved) = self.source.resolve(kids_obj)
            && let Some(kids) = resolved.as_array()
        {
            let target_id_placeholder = already_copied.unwrap_or_else(|| self.reserve(transaction, src_id));
            for kid in kids {
                if let Some(kid_id) = kid.as_reference()
                    && let Some(mapped) = self.import_field_node(
                        transaction,
                        kid_id,
                        Some(target_id_placeholder),
                        used_names,
                        visited,
                        false,
                    )?
                {
                    kept_kids.push(Object::Ref(mapped));
                }
            }
            if kept_kids.is_empty() && !(is_widget && already_copied.is_some()) {
                return Ok(None);
            }
            let mut copied = self.copy_dict(transaction, src_dict);
            copied.insert("Kids", Object::Array(kept_kids));
            if let Some(parent) = parent_target {
                copied.insert("Parent", Object::Ref(parent));
            } else {
                copied.remove("Parent");
            }
            if is_top_level {
                disambiguate_field_name(&mut copied, used_names);
            }
            transaction.put(target_id_placeholder, Object::Dict(copied))?;
            return Ok(Some(target_id_placeholder));
        }

        // Leaf widget/field: only keep if it was imported with one of our pages.
        let Some(target_id) = already_copied else {
            return Ok(None);
        };
        let mut copied = transaction.object(target_id)?.as_dict().cloned().unwrap_or_default();
        if let Some(parent) = parent_target {
            copied.insert("Parent", Object::Ref(parent));
        } else {
            copied.remove("Parent");
        }
        if is_top_level {
            disambiguate_field_name(&mut copied, used_names);
        }
        transaction.put(target_id, Object::Dict(copied))?;
        Ok(Some(target_id))
    }

    fn reserve(&mut self, transaction: &mut Transaction, source: ObjId) -> ObjId {
        let target = transaction.allocate(Object::Null);
        self.copies.insert(source, target);
        target
    }

    fn copy(&mut self, transaction: &mut Transaction, object: &Object) -> Object {
        match object {
            Object::Ref(id) => self.reference(transaction, *id).map_or(Object::Null, Object::Ref),
            Object::Array(items) => Object::Array(items.iter().map(|item| self.copy(transaction, item)).collect()),
            Object::Dict(dict) => Object::Dict(self.copy_dict(transaction, dict)),
            Object::Stream(stream) => {
                Object::Stream(Stream { dict: self.copy_dict(transaction, &stream.dict), raw: stream.raw.clone() })
            }
            other => other.clone(),
        }
    }

    fn copy_dict(&mut self, transaction: &mut Transaction, dict: &Dict) -> Dict {
        dict.iter().map(|(key, value)| (Name::new(key.as_bytes()), self.copy(transaction, value))).collect()
    }

    fn reference(&mut self, transaction: &mut Transaction, source: ObjId) -> Option<ObjId> {
        if let Some(&copy) = self.copies.get(&source) {
            return Some(copy);
        }
        if self.tree_nodes.contains(&source) {
            return Some(self.root);
        }
        if self.left_behind.contains(&source) {
            return None;
        }
        let target = self.reserve(transaction, source);
        self.pending.push((source, target));
        Some(target)
    }
}

fn disambiguate_field_name(dict: &mut Dict, used_names: &mut HashSet<String>) {
    let Some(raw) = dict.get("T").and_then(Object::as_string) else {
        return;
    };
    let original = decode_text(raw);
    if used_names.insert(original.clone()) {
        return;
    }
    let mut counter = 2usize;
    loop {
        let candidate = format!("{original}_{counter}");
        if used_names.insert(candidate.clone()) {
            dict.insert("T", Object::String(encode_text(&candidate)));
            return;
        }
        counter += 1;
    }
}

struct RemappedOutlineItem {
    title: String,
    target: Option<Target>,
    open: bool,
    children: Vec<RemappedOutlineItem>,
}

fn filter_outline_items(items: &[OutlineItem], page_map: &HashMap<ObjId, ObjId>) -> Vec<RemappedOutlineItem> {
    let mut out = Vec::new();
    for item in items {
        let children = filter_outline_items(&item.children, page_map);
        let mapped_target = match &item.target {
            Some(Target::Page { page, top }) => {
                page_map.get(&page.0).map(|&target_id| Target::Page { page: PageId(target_id), top: *top })
            }
            Some(Target::Uri(uri)) => Some(Target::Uri(uri.clone())),
            None => None,
        };
        if mapped_target.is_some() || !children.is_empty() {
            out.push(RemappedOutlineItem {
                title: item.title.clone(),
                target: mapped_target,
                open: item.open,
                children,
            });
        }
    }
    out
}

fn insert_outline_subtree(
    transaction: &mut Transaction,
    tree: &mut OutlineTree,
    parent: Option<ObjId>,
    index: usize,
    item: &RemappedOutlineItem,
) -> Result<()> {
    let mut dict: Dict = [(Name::from("Title"), Object::String(encode_text(&item.title)))].into_iter().collect();
    if let Some(target) = &item.target {
        target.write(&mut dict);
    }
    if !item.children.is_empty() {
        let count = item.children.len() as i64;
        dict.insert("Count", Object::Int(if item.open { count } else { -count }));
    }
    let id = transaction.allocate(Object::Dict(dict.clone()));
    tree.insert(parent, index, id, dict)?;
    for (child_index, child) in item.children.iter().enumerate() {
        insert_outline_subtree(transaction, tree, Some(id), child_index, child)?;
    }
    Ok(())
}
