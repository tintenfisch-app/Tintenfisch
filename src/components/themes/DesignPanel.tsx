import { useRef, useState, type ChangeEvent } from 'react'
import { ThemePreview } from '@/components/themes/ThemePreview.tsx'
import { Button } from '@/components/ui/Button.tsx'
import { Input, Select } from '@/components/ui/Field.tsx'
import { Icon } from '@/components/ui/Icon.tsx'
import { PanelSection, SidePanel } from '@/components/ui/SidePanel.tsx'
import { Swatch } from '@/components/ui/Swatch.tsx'
import { Hint, Notice, SectionLabel } from '@/components/ui/Text.tsx'
import { usePermission } from '@/hooks/usePermission.ts'
import { useDocumentStore } from '@/stores/documentStore.ts'
import { useSectionsStore } from '@/stores/sectionsStore.ts'
import { useThemesStore, type ThemeApplyScope } from '@/stores/themesStore.ts'
import { useViewportStore } from '@/stores/viewportStore.ts'
import { useWorkspaceStore } from '@/stores/workspaceStore.ts'
import type { BackgroundFit, Rgb, ThemeBlend, ThemeRole } from '@/types/protocol.ts'

const ROLE_OPTIONS: { id: ThemeRole; label: string }[] = [
  { id: 'cover', label: 'Cover' },
  { id: 'divider', label: 'Divider' },
  { id: 'content', label: 'Content' },
  { id: 'closing', label: 'Closing' },
]

const SCOPE_OPTIONS: { id: ThemeApplyScope; label: string; hint: string }[] = [
  { id: 'all', label: 'All pages', hint: 'Applies the theme to every page.' },
  { id: 'firstPageOnly', label: 'First page', hint: 'Applies only to page 1, leaving other pages unchanged.' },
  { id: 'pages', label: 'Current page', hint: 'Applies only to the currently selected page.' },
]

const MULTI_SCOPE_OPTIONS: { id: ThemeApplyScope; label: string; hint: string }[] = [
  { id: 'all', label: 'All PDFs', hint: 'Applies the theme across all loaded PDFs.' },
  { id: 'section', label: 'This PDF', hint: 'Applies only to the PDF section containing the current page.' },
  { id: 'pages', label: 'Current page', hint: 'Applies only to the currently selected page.' },
]

const rgbCss = ([r, g, b]: Rgb) => `rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)})`

export function DesignPanel() {
  const workspace = useWorkspaceStore()
  const themes = useThemesStore()
  const viewport = useViewportStore()
  const document = useDocumentStore((s) => s.document)
  const sectionsCount = useSectionsStore((s) => s.sections.length)
  const canModify = usePermission('modifyContent')
  const canAssemble = usePermission('assemble')
  const fileInput = useRef<HTMLInputElement>(null)
  const [presetName, setPresetName] = useState('')

  if (document.phase !== 'ready') return null

  const currentPageId = viewport.currentPageId ?? document.pages[0]?.id ?? null
  const currentPage = document.pages.find((p) => p.id === currentPageId) ?? document.pages[0]
  const currentInfo = currentPageId ? themes.pageInfo(currentPageId) : null
  const activeDef = themes.catalog.find((t) => t.id === themes.selectedThemeId) ?? themes.catalog[0]
  const activeVariant =
    activeDef?.variants.find((v) => v.id === themes.selectedVariantId) ?? activeDef?.variants[0]

  const hasBackdropWarning =
    currentInfo && currentInfo.backdropKind !== 'none' && currentInfo.blend === 'behind'

  async function onUpload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    await themes.uploadCustomBackground(file, currentPageId)
  }

  const readyDoc = document
  async function onInsertTemplate(role: ThemeRole) {
    const width = currentPage?.width ?? 595
    const height = currentPage?.height ?? 842
    const idx = currentPage ? readyDoc.pages.findIndex((p) => p.id === currentPage.id) : -1
    const before = idx >= 0 ? (readyDoc.pages[idx + 1]?.id ?? null) : null
    const insertedId = await themes.insertThemedPage(role, before, width, height)
    if (insertedId) viewport.focusPage(insertedId)
  }

  function commitOpacity() {
    if (themes.state?.defaultTheme && !themes.state.defaultTheme.isCustom) {
      void themes.apply(currentPageId)
    } else if (currentPageId && currentInfo?.hasThemeLayer) {
      void themes.setPageRole(currentPageId, currentInfo.role, { opacity: themes.opacity })
    }
  }

  const scopeOptions = sectionsCount >= 2 ? MULTI_SCOPE_OPTIONS : SCOPE_OPTIONS

  return (
    <SidePanel title="Design" side="right" onClose={() => workspace.showRight(null)}>
      <PanelSection>
        <SectionLabel>Apply scope</SectionLabel>
        <div className="grid grid-cols-3 gap-1">
          {scopeOptions.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => themes.setScope(opt.id)}
              className={`rounded-md border px-2 py-1.5 text-xs font-medium transition-colors ${
                themes.scope === opt.id
                  ? 'border-accent bg-accent/10 text-ink-strong'
                  : 'border-separator bg-transparent text-ink-body hover:bg-hover'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <Hint>{scopeOptions.find((opt) => opt.id === themes.scope)?.hint}</Hint>
      </PanelSection>

      <PanelSection>
        <div className="flex items-center justify-between">
          <SectionLabel>Themes</SectionLabel>
          {activeDef && (
            <span className="text-[11px] text-ink-muted">{activeDef.name}</span>
          )}
        </div>
        <div className="grid grid-cols-3 gap-2">
          {themes.catalog.map((def) => {
            const isSelected = def.id === themes.selectedThemeId
            const previewVariant =
              def.variants.find((v) => v.id === (isSelected ? themes.selectedVariantId : def.defaultVariant)) ??
              def.variants[0]
            return (
              <button
                key={def.id}
                type="button"
                disabled={!canModify || themes.busy}
                onClick={() => {
                  const vid = isSelected ? themes.selectedVariantId : def.defaultVariant
                  themes.selectDraft(def.id, vid)
                  void themes.apply(currentPageId, { themeId: def.id, variantId: vid })
                }}
                className={`group flex flex-col overflow-hidden rounded-md border text-left transition-all ${
                  isSelected
                    ? 'border-accent ring-2 ring-accent/25'
                    : 'border-separator hover:border-ink-muted'
                } disabled:opacity-50`}
                title={def.description}
              >
                <div className="aspect-[1/1.414] w-full bg-white">
                  <ThemePreview
                    themeId={def.id}
                    palette={previewVariant.palette}
                    texture={def.hasTexture && (isSelected ? themes.texture : true)}
                  />
                </div>
                <span className="truncate border-t border-separator bg-surface px-1.5 py-1 text-[11px] font-medium text-ink-strong">
                  {def.name}
                </span>
              </button>
            )
          })}
        </div>

        {activeDef && (
          <div className="mt-2 flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-ink-body">Color variants</span>
              <span className="text-[11px] text-ink-muted">{activeVariant?.name}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {activeDef.variants.map((variant) => {
                const chosen = variant.id === themes.selectedVariantId
                return (
                  <Swatch
                    key={variant.id}
                    color={`linear-gradient(135deg, ${rgbCss(variant.palette.primary)} 50%, ${rgbCss(variant.palette.secondary)} 50%)`}
                    chosen={chosen}
                    aria-label={variant.name}
                    title={variant.name}
                    disabled={!canModify || themes.busy}
                    onClick={() => {
                      themes.selectDraft(activeDef.id, variant.id)
                      void themes.apply(currentPageId, { themeId: activeDef.id, variantId: variant.id })
                    }}
                  />
                )
              })}
            </div>
          </div>
        )}
      </PanelSection>

      {currentPageId && (
        <PanelSection>
          <SectionLabel>Current page layout</SectionLabel>
          <div className="grid grid-cols-5 gap-1">
            {ROLE_OPTIONS.map((opt) => {
              const active = currentInfo?.hasThemeLayer && !currentInfo.hidden && currentInfo.role === opt.id
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={!canModify || themes.busy || !themes.state?.defaultTheme}
                  onClick={() => void themes.setPageRole(currentPageId, opt.id, { hidden: false })}
                  className={`rounded-md border px-1 py-1.5 text-[11px] font-medium transition-colors disabled:opacity-40 ${
                    active
                      ? 'border-accent bg-accent/10 text-ink-strong'
                      : 'border-separator text-ink-body hover:bg-hover'
                  }`}
                >
                  {opt.label}
                </button>
              )
            })}
            <button
              type="button"
              disabled={!canModify || themes.busy || !currentInfo?.hasThemeLayer}
              onClick={() =>
                void themes.setPageRole(currentPageId, currentInfo?.role ?? 'content', { hidden: true })
              }
              className={`rounded-md border px-1 py-1.5 text-[11px] font-medium transition-colors disabled:opacity-40 ${
                currentInfo?.hidden
                  ? 'border-accent bg-accent/10 text-ink-strong'
                  : 'border-separator text-ink-body hover:bg-hover'
              }`}
            >
              Hide
            </button>
          </div>
          {hasBackdropWarning && (
            <Notice className="mt-1">
              {currentInfo.backdropKind === 'whiteRect'
                ? 'Detected a full-page white backdrop rectangle. Enable auto-remove below or switch to Multiply blend.'
                : 'Detected a full-page image/scan. Switch Blend mode to Multiply so the theme stays visible.'}
            </Notice>
          )}
        </PanelSection>
      )}

      <PanelSection>
        <SectionLabel>Appearance & guides</SectionLabel>
        <label className="flex flex-col gap-1 text-xs text-ink-body">
          <div className="flex justify-between">
            <span>Background opacity</span>
            <span className="tabular-nums text-ink-strong">{Math.round(themes.opacity * 100)}%</span>
          </div>
          <input
            type="range"
            min={0.1}
            max={1}
            step={0.05}
            value={themes.opacity}
            disabled={!canModify}
            onChange={(e) => themes.setOpacity(Number(e.target.value))}
            onPointerUp={commitOpacity}
            onKeyUp={(e) => {
              if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(e.key)) {
                commitOpacity()
              }
            }}
          />
        </label>

        <div className="flex items-center justify-between gap-2 text-xs text-ink-body">
          <span>Blend mode</span>
          <Select
            className="w-[160px]"
            value={themes.blend}
            disabled={!canModify || themes.busy}
            onChange={(e) => {
              const blend = e.target.value as ThemeBlend
              themes.setBlend(blend)
              if (themes.state?.defaultTheme && !themes.state.defaultTheme.isCustom) {
                void themes.apply(currentPageId, {})
              } else if (currentPageId && currentInfo?.hasThemeLayer) {
                void themes.setPageRole(currentPageId, currentInfo.role, { blend })
              }
            }}
          >
            <option value="behind">Behind content</option>
            <option value="multiply">Multiply (over scans)</option>
          </Select>
        </div>

        {activeDef?.hasTexture && (
          <label className="flex items-center gap-2 text-xs text-ink-body">
            <input
              type="checkbox"
              checked={themes.texture}
              disabled={!canModify || themes.busy}
              onChange={(e) => {
                themes.setTexture(e.target.checked)
                if (themes.state?.defaultTheme && !themes.state.defaultTheme.isCustom) {
                  void themes.apply(currentPageId)
                }
              }}
            />
            Subtle background wave texture
          </label>
        )}

        <label className="flex items-center gap-2 text-xs text-ink-body">
          <input
            type="checkbox"
            checked={themes.removeWhiteBackdrop}
            onChange={(e) => themes.setRemoveWhiteBackdrop(e.target.checked)}
          />
          Auto-remove opaque white backdrops
        </label>

        <label className="flex items-center gap-2 text-xs text-ink-body">
          <input
            type="checkbox"
            checked={themes.showMarginGuides}
            onChange={(e) => themes.setShowMarginGuides(e.target.checked)}
          />
          Show safe-margin guides (editor only)
        </label>

        <label className="flex items-center gap-2 text-xs text-ink-body">
          <input
            type="checkbox"
            checked={themes.snapToMargins}
            onChange={(e) => themes.setSnapToMargins(e.target.checked)}
          />
          Snap new text & images to margins
        </label>

        <label className="flex items-center gap-2 text-xs text-ink-body">
          <input
            type="checkbox"
            checked={themes.inheritThemeOnBlankPage}
            onChange={(e) => themes.setInheritThemeOnBlankPage(e.target.checked)}
          />
          New blank pages inherit theme
        </label>
      </PanelSection>

      <PanelSection>
        <SectionLabel>Insert themed page</SectionLabel>
        <div className="grid grid-cols-2 gap-1.5">
          {ROLE_OPTIONS.map((opt) => (
            <Button
              key={opt.id}
              disabled={!canAssemble || !canModify || themes.busy}
              onClick={() => void onInsertTemplate(opt.id)}
            >
              <Icon name="file-add" className="size-4" />
              {opt.label} page
            </Button>
          ))}
        </div>
      </PanelSection>

      <PanelSection>
        <SectionLabel>Custom background</SectionLabel>
        <div className="flex items-center gap-2">
          <Select
            className="w-[120px]"
            aria-label="Image fit"
            value={themes.customFit}
            onChange={(e) => {
              const fit = e.target.value as BackgroundFit
              themes.setCustomFit(fit)
              const active = themes.activePresetId
                ? themes.savedPresets.find((p) => p.id === themes.activePresetId)
                : undefined
              if (active?.kind === 'customImage') {
                void themes.updatePresetFit(active.id, fit, currentPageId)
              }
            }}
          >
            <option value="cover">Cover</option>
            <option value="contain">Contain</option>
            <option value="stretch">Stretch</option>
          </Select>
          <Button
            className="flex-1"
            disabled={!canModify || themes.busy}
            onClick={() => fileInput.current?.click()}
          >
            <Icon name="image-add" className="size-4" />
            Upload PNG / JPG / WebP / SVG
          </Button>
          <input
            ref={fileInput}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/avif,image/svg+xml"
            hidden
            onChange={(e) => void onUpload(e)}
          />
        </div>

        <div className="mt-2 flex items-center gap-2">
          <Input
            className="flex-1"
            placeholder="Preset name…"
            value={presetName}
            onChange={(e) => setPresetName(e.target.value)}
          />
          <Button
            disabled={themes.busy}
            onClick={() => {
              void themes.saveCurrentAsPreset(presetName)
              setPresetName('')
            }}
          >
            Save preset
          </Button>
        </div>

        {themes.savedPresets.length > 0 && (
          <div className="mt-2 flex flex-col gap-1.5">
            <span className="text-xs font-medium text-ink-body">My Themes</span>
            <div className="flex flex-col gap-1.5">
              {themes.savedPresets.map((preset) => {
                const isActive = preset.id === themes.activePresetId
                return (
                  <div
                    key={preset.id}
                    className={`flex items-center gap-1.5 rounded-md border bg-surface p-1 transition-colors ${
                      isActive ? 'border-accent bg-accent/5' : 'border-separator'
                    }`}
                  >
                    {preset.previewUrl ? (
                      <img
                        src={preset.previewUrl}
                        alt=""
                        className="size-7 flex-none rounded object-cover"
                      />
                    ) : (
                      <div className="flex size-7 flex-none items-center justify-center rounded bg-hover">
                        <Icon name="mask" className="size-4 text-ink-muted" />
                      </div>
                    )}
                    <button
                      type="button"
                      className="min-w-0 flex-1 truncate text-left text-[11px] font-medium text-ink-strong hover:text-accent"
                      disabled={!canModify || themes.busy}
                      onClick={() => void themes.applySavedPreset(preset, currentPageId)}
                    >
                      {preset.name}
                    </button>
                    {preset.kind === 'customImage' && (
                      <Select
                        className="w-[82px] flex-none text-[11px]"
                        aria-label={`Fit mode for ${preset.name}`}
                        value={preset.fit ?? themes.customFit}
                        disabled={!canModify || themes.busy}
                        onChange={(e) =>
                          void themes.updatePresetFit(preset.id, e.target.value as BackgroundFit, currentPageId)
                        }
                      >
                        <option value="cover">Cover</option>
                        <option value="contain">Contain</option>
                        <option value="stretch">Stretch</option>
                      </Select>
                    )}
                    <button
                      type="button"
                      aria-label={`Delete ${preset.name}`}
                      className="flex-none rounded p-0.5 text-ink-muted hover:bg-hover hover:text-ink-strong"
                      onClick={() => void themes.deleteSavedPreset(preset.id)}
                    >
                      <Icon name="delete" className="size-3.5" />
                    </button>
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </PanelSection>

      {themes.state?.defaultTheme && (
        <PanelSection>
          <div className="flex gap-2">
            <Button
              className="flex-1"
              disabled={!canModify || themes.busy || !currentPageId}
              onClick={() => currentPageId && void themes.remove([currentPageId])}
            >
              Remove from page
            </Button>
            <Button
              className="flex-1"
              disabled={!canModify || themes.busy}
              onClick={() => void themes.remove(null)}
            >
              Remove theme
            </Button>
          </div>
        </PanelSection>
      )}

      {themes.notice && <Notice>{themes.notice}</Notice>}
    </SidePanel>
  )
}
