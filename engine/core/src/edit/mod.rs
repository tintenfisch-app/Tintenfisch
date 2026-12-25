mod bulk_text_edit;
mod caret_lines;
mod content_patch;
mod edit_plan;
mod fallback_font;
mod glyph_encoder;
mod line_breaker;
mod line_placer;
mod new_paragraph;
mod page_text;
mod paragraph_layout;
mod paragraph_planner;
mod paragraph_source;
mod record_edits;
mod show_writer;
mod text_match;
mod text_style;

pub use bulk_text_edit::{
    BulkTextEdit, BulkTextPlan, BulkTextTarget, TextAnchor, TextReplaceMode, plan_bulk_text_edit,
};
pub use content_patch::{ContentPatch, EditTarget};
pub use edit_plan::EditPlan;
pub(crate) use fallback_font::FallbackGlyphs;
pub use new_paragraph::NewParagraph;
pub use page_text::PageText;
pub use paragraph_planner::{ParagraphEdit, ParagraphPlanner};
pub use paragraph_source::ParagraphText;
pub use record_edits::RecordEdits;
pub use show_writer::ShowWriter;
pub use text_match::{
    TextMatch, TextMatchMode, TextMatchOptions, TextMatchTarget, TextMatcher, apply_text_patches,
};
pub(crate) use text_match::{
    display_bounds_of_lines, normalize_text, paragraph_ranges, paragraph_text, pattern_of,
};
pub use text_style::{ClusterStyle, FontPick, StyleChange, TextStyle};
