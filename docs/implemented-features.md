# Implemented Features Documentation

Complete reference of all features, bug fixes, architecture changes, protocol commands, keyboard shortcuts, and tests implemented across this project session (commits `4389349` through `f22efa1`, building on `dca6e2b`).

---

## Architecture Overview

Tintenfisch keeps all PDF parsing, matching, geometry, and content-stream mutation inside its Rust core engine, exposed to the browser through a thin WebAssembly layer and a typed Web Worker protocol.

```
React UI (src/components/*)
   │  reads/dispatches
   ▼
Zustand Stores (src/stores/*)
   │  EngineClient.request(Command)
   ▼
Web Worker (src/worker/EngineHost.ts)
   │  wasm-bindgen calls
   ▼
WASM Bridge (engine/wasm/src/engine_*.rs)
   │  delegates
   ▼
Rust Core Engine (engine/core/src/*)
```

All document mutations execute as atomic transactions with single-step Undo/Redo support. When an edit touches a shared Form XObject on only a subset of pages, the engine copies the Form XObject for those pages so untouched pages remain unchanged.

---

## 1. Cross-Page Image Matching, Multi-Select & Move Fixes

Commits: `4389349`, `f22efa1`

### Capabilities
- **Duplicate image / watermark detection:** Detects identical images across the document even when stored under distinct XObject IDs or inside shared Form XObjects.
- **Scoped matching:**
  - `Same position` (with configurable position tolerance, default `4 pt`)
  - `Find anywhere` across all pages or filtered page ranges
- **Single & multi-image selection:**
  - Click to select a single foreground image (`Ctrl+Alt+click` targets background/full-page images).
  - `Ctrl+click` / `Cmd+click` toggles multiple individual images across the page or document.
  - `Select all matching (N)` selects all matching copies for bulk inspection before deleting or replacing.
- **Bulk operations (single undo):**
  - Replace all selected images with a new image file (fitting proportionally inside each frame).
  - Delete all selected or matching images across all pages in one atomic undo step.
  - Nudge selected images with `Arrow` (`1 pt`) or `Shift+Arrow` (`10 pt`).
- **Clipped & Form XObject move fixes:**
  - Moving a clipped image translates its exclusive clip path along with the image so repeated moves never crop or erase it.
  - Moving a single-image Form XObject with a `/BBox` (such as full-page watermarks) updates the Form XObject `/Matrix` so the image remains visible anywhere on the page.
  - Shared Form XObjects isolate single-page moves from other pages automatically.

### Key Modules
- **Rust core:** `engine/core/src/document/document_images.rs`, `engine/core/src/page_images/image_edit.rs`, `engine/core/src/page_images/placed_image.rs`, `engine/core/src/edit/content_patch.rs`
- **WASM:** `engine/wasm/src/engine_images.rs`
- **Frontend:** `src/stores/imagesStore.ts`, `src/components/images/ImageLayer.tsx`, `src/components/images/ImageBox.tsx`, `src/components/images/ImageControls.tsx`

---

## 2. Cross-Page Text Matching & Footer Removal

Commits: `686ea55`, `c925ae1`

### Capabilities
- **Three matching modes** in the **Edit across pages** sidebar section:
  - **Same text (`exact`):** Matches paragraphs with identical normalized text across pages.
  - **Pattern (`pattern`):** Matches structurally similar text with varying numbers (e.g., `Page 1 of 12`, `Page 2 of 12`) at matching vertical band positions without matching unrelated body text.
  - **Footer area (`footerBand`):** Detects and selects multi-column footers within a configurable bottom margin (`marginPt`), with optional toggles to include horizontal rules (`includeRules`) and small images (`includeImages`) in the footer band.
- **Checklist & page range filtering:** Every match can be individually checked/unchecked and filtered by page range before applying changes.
- **Atomic deletion:** Deletes selected text matches, optional rules, and optional images in a single undo step. Shared Form XObject footers can be deleted on a single page without affecting other pages.
- **Raw text preservation:** Paragraph text extraction preserves soft-wrap separators via `ParagraphSource` instead of unconditionally inserting `\n`.

### Key Modules
- **Rust core:** `engine/core/src/edit/text_match.rs`, `engine/core/src/document/document_text.rs`, `engine/core/src/text/text_extractor.rs`, `engine/core/src/text/show_record.rs`
- **WASM:** `engine/wasm/src/engine_editing.rs`
- **Frontend:** `src/stores/textMatchStore.ts`, `src/components/editing/RemoveAcrossPages.tsx`, `src/components/editing/TextMatchOverlay.tsx`, `src/components/editing/EditPanel.tsx`

---

## 3. Bulk Text Editing, Mini Toolbar & Edit-All Flow

Commits: `c925ae1`, `f22efa1`

### Capabilities
- **Four bulk action tabs** in `RemoveAcrossPages`:
  - **Replace:**
    - Full replacement (`full`)
    - Substring find & replace (`substring`) with match case, whole word, preserve case, and regex options (built via `src/lib/textReplace.ts`)
    - Pattern template rewrite (`pattern`) preserving each page's captured numbers (e.g., `Page {1} of {2}`)
    - Direct per-target replacement (`exactPerTarget`)
  - **Style:** Bulk font family, font size, bold, italic, and color updates. Existing per-target formatting is preserved unless explicitly changed.
  - **Move:** Relative `dx` / `dy` offset and optional reflow width across all checked targets.
  - **Delete:** Removes all checked targets atomically.
- **Position-preserving anchor default:** Defaults to `left` anchor so editing text on the right side of a page (e.g., `OM700R` → `OM7`) keeps the left edge pinned instead of shifting right. Explicit `auto`, `center`, and `right` anchors remain selectable.
- **MS Word-style floating `TextMiniToolbar`:**
  - Appears next to the selected paragraph during text editing.
  - Auto-positions above (clearing the frame and move handle with `22 px` gap) or below (`12 px` gap) and clamps horizontally to avoid overlapping the editing area.
  - Quick style controls and one-click trigger to edit/rename similar matches across pages.
- **Inline Rename (`F2`):** Renames matched occurrences directly on the page via `InlineRenameWidget`.
- **Edit All (`LiveSyncBar`) & match navigation:**
  - Edits happen cleanly on the current page only (cross-page live preview ghosts were removed per user feedback).
  - Match navigation (`← 1/N →`) works consistently across all matched paragraphs without disappearing when stepping to another match.
  - Pressing **Apply all** commits edits across all selected matches in one undo step.
- **Multi-paragraph selection:** `Ctrl+click` / `Cmd+click` selects multiple individual text blocks for bulk move or delete.

### Key Modules
- **Rust core:** `engine/core/src/edit/bulk_text_edit.rs`, `engine/core/src/edit/edit_plan.rs`, `engine/core/src/edit/fallback_font.rs`, `engine/core/src/edit/text_match.rs`
- **WASM:** `engine/wasm/src/engine_editing.rs`
- **Frontend:** `src/stores/textMatchStore.ts`, `src/lib/textReplace.ts`, `src/components/editing/TextMiniToolbar.tsx`, `src/components/editing/InlineRenameWidget.tsx`, `src/components/editing/LiveSyncBar.tsx`, `src/components/editing/RemoveAcrossPages.tsx`, `src/components/editing/TextMatchOverlay.tsx`, `src/components/text/TextLayer.tsx`

---

## 4. Vector / SVG Editing, Multi-Select & Template Matching

Commits: `05301a6`, `c925ae1`

### Capabilities
- **Dedicated Shapes tool (`shapes`):** Detects, renders, selects, and edits drawn vector paths (lines, rectangles, curves, filled/stroked shapes) directly inside PDF content streams.
- **CAD-style selection:**
  - Single-click selects an individual vector shape (or form group).
  - `Ctrl+click` / `Cmd+click` toggles multiple distinct shapes across the page.
  - AutoCAD-style marquee box: drag **left → right** for Window selection (solid blue, fully enclosed shapes) or **right → left** for Crossing selection (dashed green, intersecting geometry).
  - `Ctrl+A` selects all vectors across the document.
- **Accurate cross-page template matching:**
  - Match single or multi-shape vector templates across pages.
  - Scope options: `Same position` (with tolerance) or `Anywhere`.
  - Strictness options: `Exact`, `Same shape & size`, or `Scaled shape`.
  - Page range filtering.
- **Editing & SVG round-tripping:**
  - Affine transform (move / scale / rotate) for single or multi-page targets.
  - Bulk restyle (stroke color, fill color, line width, dash pattern: solid / dashed / dotted) preserving mixed values where unchanged.
  - Vertex/segment reshaping (`reshapeVector`).
  - Z-order reordering (`front` / `back`).
  - Export selected vectors as SVG, insert new SVG artwork onto a page, or replace selected vectors with SVG.
  - Single-step atomic undo for multi-page edits and deletions (including shared Form XObject icons).

### Key Modules
- **Rust core:** `engine/core/src/page_vectors/placed_vector.rs`, `engine/core/src/page_vectors/vector_edit.rs`, `engine/core/src/page_vectors/vector_match.rs`, `engine/core/src/page_vectors/svg_codec.rs`, `engine/core/src/document/document_vectors.rs`, `engine/core/src/content/drawings.rs`, `engine/core/src/content/path_draw.rs`
- **WASM:** `engine/wasm/src/engine_vectors.rs`
- **Frontend:** `src/stores/vectorsStore.ts`, `src/components/vectors/VectorLayer.tsx`, `src/components/vectors/VectorControls.tsx`, `src/components/vectors/vectorGeometry.ts`

---

## 5. Unified Mixed-Object Selection & Global `Esc`

Commits: `c925ae1`, `f22efa1`

### Capabilities
- **Dedicated `Select objects` tool (`objects`):** Selects and manipulates images, text paragraphs, and vector shapes together in one selection set.
- **Cross-tool selection persistence:** Multi-selection stays intact while switching between `edit`, `shapes`, and `objects` (`MULTI_SELECT_TOOLS`).
- **Type filter chips:** Toggle `Text`, `Images`, and `Shapes` independently (all enabled by default).
- **Click & marquee selection (including underlying objects):**
  - Single click priority: `Text → foreground Image → SVG` (`Ctrl+Alt+click` selects background images).
  - Marquee selection (`L→R` Window solid blue / `R→L` Crossing dashed green) queries the `textParagraphs` endpoint directly (no center-point `hitText` misses), checks rotated 4-corner bounding boxes, and includes **underlying/background images** (`ignoreBackground = false`), overlapping paragraphs, and all vector shapes in one atomic update.
  - Async selection calls use a sequence guard so rapid clicks/drags never apply stale results.
  - `Ctrl+A` in `objects` mode selects all enabled object types across the entire document (using `textParagraphs` and including background images).
- **Unified bulk actions (`MixedSelectionControls` in `ContextBar`):**
  - Displays selected counts per type (`N images · M text · K shapes`).
  - Expandable quick tabs (`Move`, `Text`, `Images`, `Shapes`) exposing applicable bulk actions.
  - Dragging inside a selected object moves the entire mixed selection atomically via `moveObjects`.
  - Deleting removes the entire mixed selection atomically via `deleteObjects` (single undo, copying shared Form XObjects once per page).
- **Mixed template matching popover:**
  - Matches combined image + text + vector groups across pages (`Same position` ±tolerance or `Anywhere`).
  - Supports text mode (`exact` / `pattern`), vector strictness, and page range filtering.
  - Match checklist with `Add to selection` and `Delete` actions.
- **Global `Esc` (`clearAllSelections`):** Pressing `Esc` clears active editing, text matches, picked text blocks, live sync, text selection, comments, form fields, images, vectors, object matches, and links in one action (and leaves the active tool on a second `Esc` when nothing is selected).

### Key Modules
- **Rust core:** `engine/core/src/document/document_objects.rs`, `engine/core/src/edit/text_match.rs` (`page_paragraphs`)
- **WASM:** `engine/wasm/src/engine_objects.rs`, `engine/wasm/src/engine_editing.rs` (`textParagraphs`)
- **Frontend:** `src/stores/objectSelectionStore.ts`, `src/components/objects/ObjectSelectLayer.tsx`, `src/components/objects/MixedSelectionControls.tsx`, `src/hooks/useKeyboardShortcuts.ts`, `src/components/layout/ContextBar.tsx`, `src/components/tools/toolCatalog.ts`

---

## 6. Automatic Background Font Downloads, Subset Matching & Fallback Classification

Commit: `f22efa1` (plus follow-up generalizations in working tree)

### Capabilities
- **Automatic background preloading on document load (including Form XObjects):**
  - When a document becomes ready, `preloadDocumentFonts()` scans `pageFonts` across all pages, deduplicates by `baseFont`, and downloads matching full fonts in the background from **Fontsource** (`cdn.jsdelivr.net`) and **Fontshare** (`cdn.fontshare.com`) — **including embedded subsetted fonts** (such as `AXAQTI+FredokaOne-Regular` that only contain a subset of glyphs).
  - `DocumentView::fonts()` recursively walks all drawn Form XObjects (cycle-safe via `HashSet`) so embedded fonts inside headers, footers, watermarks, or nested forms are discovered and preloaded too.
  - Respects explicit user refusal (`tintenfisch.fontDownloads === 'refused'`), and does not pop up the consent dialog automatically when entering edit mode or clicking text. (The **Font downloads** dialog remains accessible from the menu.)
  - Deduplicates in-flight downloads, only marks fonts as completed on success (allowing offline failures to retry later), and refreshes an open edit session automatically when a newly downloaded font finishes registering.
  - Uses `Promise.allSettled` when fetching font subsets so a missing `latin-ext` subset never discards a successfully downloaded `latin` TTF, and falls back across alternate catalog sources (`matchCandidates`) when a dual-hosted font fails on the primary CDN.
- **Offline & download-failure warnings:**
  - Adds a `'fonts'` toast source in `toastStore` rendered as a dismissible amber warning banner in `Toasts`.
  - Shows a clear offline warning if `navigator.onLine === false`, or a download-failure warning if catalog/font fetches fail, and clears the warning automatically when subsequent downloads succeed.
- **General PostScript & subsetted font name matching (`FontMatcher` + `font_name.rs`):**
  - Strips `ABCDEF+` subset prefixes both inside the Rust `FontProgram::family_name()` reader and in `FontMatcher`.
  - Splits on whitespace, hyphens, underscores, commas, `+`, acronym-aware CamelCase boundaries (e.g., `IBMPlexSansCond` → `IBM Plex Sans Cond`), and digit boundaries.
  - Expands common PostScript width abbreviations (`Cond`/`Cnd`/`Cn` → `Condensed`, `Comp`/`Cmp`, `Ext`/`Exp`, `Nar`, `SemiCond`, `ExtraCond`) and strips optional foundry/edition suffixes (`PSMT`, `MT`, `PS`, `OT`, `TTF`, `OTF`, `W00`–`W09`, `LT`, `BT`, `EF`, `Pro`, `Std`, `Com`).
  - Recognizes abbreviated PostScript style tokens (`Bd`, `Sb`, `Db`, `Eb`, `Ub`, `Lt`, `Md`, `Blk`, `Hv`, `Reg`, `Rg`, `It`, `Obl`, `BoldIt`, etc.) and strips concatenated trailing style suffixes (e.g., `AXAQTI+FredokaOne-Regular` → `Fredoka One`, `BBBBBB+RobotoBoldItalic` → `Roboto` 700 italic).
  - Honors `bold: true` over misleading `OS/2` weights `< 600` on fallback matches.
- **Automatic serif / sans / mono & bold/italic fallback detection (`FallbackFace::for_font_detected` + `FontProgram::detect_family`):**
  - Checks PostScript style suffixes, PDF `Flags`, `OS/2` weight (`>= 600`), `StemV` (`>= 130.0`), `|ItalicAngle|` (`>= 1.0`), `post.is_fixed_pitch`, `OS/2.panose`, and `OS/2.sFamilyClass`.
  - When a PDF strips/zeros all serif metadata (e.g. `Flags = 4`, zeroed `OS/2` class and `PANOSE`), `classify_from_outlines()` inspects the embedded font's actual glyph outlines for stroke-width contrast (vertical stem vs. horizontal bar) and baseline serif flare to classify `Serif` vs. `Sans` automatically.
  - Uses general typographic family keywords (`didot`, `bodoni`, `baskerville`, `caslon`, `palatino`, `playfair`, `cormorant`, `cinzel`, `merriweather`, `lora`, `crimson`, etc.) as additional hints.

### Limitations (Commercial & Proprietary Fonts)
- Commercial fonts that are **not hosted on free open-font CDNs (Fontsource or Fontshare)** cannot be downloaded automatically by Tintenfisch.
  - Example: in the sample catalog PDF, `ENT-ORAL` uses **`AWZBPO+TheSeasons-Bd`** (*The Seasons Bold*), which is a commercial font (not hosted on free CDNs Fontsource or Fontshare), so the exact *The Seasons* font file cannot be downloaded automatically.
- In these cases, Tintenfisch uses the detected family, weight, and slant to fall back to the closest open font — for example, **bold serif** (`Source Serif 4 Bold` online / `LiberationSerif-Bold.ttf` offline) instead of bold sans-serif. Users who want a closer editorial serif look for a specific heading can also manually select a matching font such as **Playfair Display** or **Cormorant Garamond** from the Font Picker.

### Key Modules
- **Rust core:** `engine/core/src/fonts/fallback_face.rs`, `engine/core/src/fonts/font.rs`, `engine/core/src/fonts/font_program.rs`, `engine/core/src/fonts/font_name.rs`, `engine/core/src/fonts/mod.rs`, `engine/core/src/document/document_view.rs`
- **Frontend:** `src/stores/fontStore.ts`, `src/lib/FontMatcher.ts`, `src/stores/toastStore.ts`, `src/components/layout/Toasts.tsx`, `src/components/text/TextLayer.tsx`

---

## Keyboard Shortcuts

| Shortcut | Context | Action |
| --- | --- | --- |
| `Ctrl` / `Cmd` + Click | `edit`, `shapes`, `objects` | Toggle object in multi-selection |
| `Ctrl` / `Cmd` + `Alt` + Click | `edit`, `objects` | Toggle background / full-page image |
| Drag Left → Right | `shapes`, `objects` | AutoCAD Window marquee (enclosed only, solid blue) |
| Drag Right → Left | `shapes`, `objects` | AutoCAD Crossing marquee (intersecting, dashed green) |
| `Ctrl` / `Cmd` + `A` | `shapes`, `objects` | Select all enabled objects across document |
| `Arrow` / `Shift+Arrow` | Multi-select (`images`, `text`, `shapes`, `objects`) | Nudge selected objects by `1 pt` / `10 pt` |
| `Delete` / `Backspace` | Any selection | Delete selected objects in one atomic undo |
| `F2` | `edit` (active paragraph) | Start inline rename across matches |
| `Esc` | Global | Clear all active selections / exit tool if nothing selected |
| `Ctrl` / `Cmd` + `Z` / `Y` | Global | Undo / Redo atomic changes |

---

## Worker Protocol Reference (`src/types/protocol.ts`)

| Domain | Commands Added |
| --- | --- |
| **Images** | `matchingImages`, `matchingImagesWithOptions`, `deleteMatchingImages`, `deleteImagesMany`, `moveImagesMany`, `replaceImagesMany` |
| **Text Matching & Bulk Edit** | `matchingText`, `paragraphInfo`, `textParagraphs`, `deleteTextMatches`, `previewBulkText`, `clearBulkPreview`, `editTextMatches` |
| **Vectors / SVGs** | `vectors`, `matchingVectors`, `matchingVectorGroups`, `transformVectors`, `transformVectorsMany`, `restyleVectors`, `restyleVectorsMany`, `reshapeVector`, `reorderVectors`, `deleteVectors`, `exportVectorsSvg`, `insertSvg`, `replaceVectorsWithSvg` |
| **Mixed Objects** | `deleteObjects`, `moveObjects`, `matchingObjectGroups` |

---

## Verification Status

Latest verified test & build state:
- **Rust core:**
  - Font unit tests (`cargo test -p tintenfisch --lib -- font`): `17 passed, 0 failed`
  - Engine integration (`format_text`, `text_match`): `15 passed, 0 failed, 1 ignored` (plus prior `edit_images`, `mixed_objects`, `edit_vectors`: all passing at `f22efa1`)
- **WASM build:** `pnpm build:wasm` succeeded (`engine/wasm/pkg`)
- **TypeScript:** `npx tsc -b` passed with `0 errors`
- **Frontend tests:** Vitest `49 files passed`, `196 / 196 tests passed`
- **Lint:** `oxlint` `0 warnings, 0 errors`

> **Note:** `README.md` still reflects the pre-auto-download font privacy wording ("It asks before it does") from upstream. Update `README.md` if you plan to merge or release with automatic background font preloading enabled.
