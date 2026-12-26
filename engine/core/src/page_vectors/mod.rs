mod placed_vector;
mod svg_codec;
mod vector_edit;
mod vector_match;

pub use placed_vector::{
    DisplayPoint, DisplaySegment, PlacedVector, VectorMatch, VectorShapeKind, build_svg_d,
};
pub use svg_codec::{ParsedSvg, SvgShape, export_svg, parse_svg};
pub use vector_edit::{VectorEdit, VectorOrder, VectorStylePatch};
pub use vector_match::{
    VectorGroupMatch, VectorMatchOptions, VectorMatchScope, VectorMatchStrictness, find_matching_vectors,
};
pub(crate) use vector_match::{same_edge_position, shapes_match, union_frame};
