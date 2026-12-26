use std::collections::HashSet;

use crate::content::{ContentStream, Drawings, ImageSource, Segment};
use crate::error::{Error, Result};
use crate::geometry::Matrix;
use crate::page_images::ImageFrame;
use crate::pages::Page;
use crate::render::DisplaySpace;
use crate::store::ObjectStore;
use crate::syntax::{Dict, ObjId, Object};

const MAX_OBJECT_DEPTH: usize = 8;
const IGNORED_STREAM_KEYS: [&str; 2] = ["Length", "DL"];

#[derive(Clone, Debug, PartialEq)]
pub struct PlacedImage {
    pub scope: Option<ObjId>,
    pub ordinal: usize,
    pub source: ImageSource,
    pub matrix: Matrix,
    pub resources: Dict,
    pub frame: ImageFrame,
}

impl PlacedImage {
    pub fn on_page(store: &ObjectStore, page: &Page) -> Result<Vec<PlacedImage>> {
        let space = DisplaySpace::of(page)?;
        let drawings = Drawings::of(store, page)?;
        Ok(drawings
            .images
            .into_iter()
            .map(|draw| PlacedImage {
                scope: draw.scope,
                ordinal: draw.ordinal,
                source: draw.source,
                frame: ImageFrame::of(&draw.matrix.then(&space.user_to_display())),
                matrix: draw.matrix,
                resources: draw.resources,
            })
            .collect())
    }

    pub fn nth(store: &ObjectStore, page: &Page, index: usize) -> Result<PlacedImage> {
        PlacedImage::on_page(store, page)?
            .into_iter()
            .nth(index)
            .ok_or_else(|| Error::new(format!("page {} has no image {index}", page.id)))
    }

    pub fn same_source(&self, store: &ObjectStore, other: &PlacedImage) -> bool {
        match (&self.source, &other.source) {
            (ImageSource::XObject { id: left, .. }, ImageSource::XObject { id: right, .. }) => {
                if left == right {
                    return true;
                }
                let mut seen = HashSet::new();
                objects_match(store, &Object::Ref(*left), &Object::Ref(*right), &mut seen, 0)
            }
            (
                ImageSource::Inline { dict: left_dict, data: left_data },
                ImageSource::Inline { dict: right_dict, data: right_data },
            ) => {
                left_data == right_data
                    && dicts_match(store, left_dict, right_dict, false, &mut HashSet::new(), 0)
            }
            _ => false,
        }
    }

    pub fn content(&self, store: &ObjectStore, page: &Page) -> Result<ContentStream> {
        let Some(form) = self.scope else { return ContentStream::load(store, page) };
        let object = store.object(form)?;
        let stream = object.as_stream().ok_or_else(|| Error::new("a form XObject is not a stream"))?;
        let data = store.decode_stream(stream)?.data;
        Ok(ContentStream::parse(vec![Segment { stream: form, data }]))
    }
}

fn objects_match(
    store: &ObjectStore,
    left: &Object,
    right: &Object,
    seen: &mut HashSet<(ObjId, ObjId)>,
    depth: usize,
) -> bool {
    if depth > MAX_OBJECT_DEPTH {
        return false;
    }
    if let (Object::Ref(a), Object::Ref(b)) = (left, right) {
        if a == b {
            return true;
        }
        if !seen.insert((*a, *b)) {
            return true;
        }
    }
    let (Ok(left), Ok(right)) = (store.resolve(left), store.resolve(right)) else {
        return false;
    };
    match (&left, &right) {
        (Object::Stream(a), Object::Stream(b)) => {
            a.raw.as_ref() == b.raw.as_ref() && dicts_match(store, &a.dict, &b.dict, true, seen, depth + 1)
        }
        (Object::Dict(a), Object::Dict(b)) => dicts_match(store, a, b, false, seen, depth + 1),
        (Object::Array(a), Object::Array(b)) => {
            a.len() == b.len()
                && a.iter().zip(b).all(|(item_a, item_b)| objects_match(store, item_a, item_b, seen, depth + 1))
        }
        (Object::Int(a), Object::Real(b)) | (Object::Real(b), Object::Int(a)) => (*a as f64) == *b,
        _ => left == right,
    }
}

fn dicts_match(
    store: &ObjectStore,
    left: &Dict,
    right: &Dict,
    ignore_stream_keys: bool,
    seen: &mut HashSet<(ObjId, ObjId)>,
    depth: usize,
) -> bool {
    let skip = |name: &crate::syntax::Name| {
        ignore_stream_keys && IGNORED_STREAM_KEYS.iter().any(|key| name.is(key))
    };
    let left_count = left.iter().filter(|(name, _)| !skip(name)).count();
    let right_count = right.iter().filter(|(name, _)| !skip(name)).count();
    if left_count != right_count {
        return false;
    }
    left.iter().filter(|(name, _)| !skip(name)).all(|(name, value)| {
        right.get_name(name).is_some_and(|other| objects_match(store, value, other, seen, depth + 1))
    })
}
