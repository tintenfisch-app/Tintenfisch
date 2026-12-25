import type { Rgb, ThemePalette, ThemeRole } from '@/types/protocol.ts'

function rgbCss([r, g, b]: Rgb): string {
  return `rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)})`
}

export interface ThemePreviewProps {
  themeId: string
  palette: ThemePalette
  role?: ThemeRole
  texture?: boolean
  className?: string
}

/** Crisp inline SVG mini-preview mirroring the Rust PDF vector generators. */
export function ThemePreview({ themeId, palette, role = 'content', texture = false, className = 'h-full w-full' }: ThemePreviewProps) {
  const primary = rgbCss(palette.primary)
  const secondary = rgbCss(palette.secondary)
  const dark = rgbCss(palette.dark)
  const muted = rgbCss(palette.muted)
  const w = 100
  const h = 141.4

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className={className} aria-hidden="true">
      <rect x="0" y="0" width={w} height={h} fill="#ffffff" />
      {texture && (
        <g stroke={themeId === 'tech-corners' ? muted : primary} strokeWidth="0.45" strokeOpacity="0.14" fill="none">
          {[14, 24, 34, 44, 54, 64, 74, 84, 94, 104, 114, 124].map((y) => (
            <path key={y} d={`M0 ${y} Q 12 ${y - 2} 25 ${y} T 50 ${y} T 75 ${y} T 100 ${y}`} />
          ))}
        </g>
      )}

      {themeId === 'flow-wave' && (
        <g>
          <path d={`M0 0 L${w} 0 C 88 23, 66 11, 50 7 C 34 3, 14 2, 0 28 Z`} fill={primary} />
          {role === 'divider' && (
            <>
              <rect x="0" y={h * 0.34} width={w} height={h * 0.24} fill={primary} fillOpacity="0.12" />
              <rect x="0" y={h * 0.34} width="2.5" height={h * 0.24} fill={primary} />
            </>
          )}
          <path d={`M0 ${h} C 14 ${h - 8}, 56 ${h - 5}, 80 ${h - 21} C 92 ${h - 28}, 97 ${h - 36}, ${w} ${h - 45} L${w} ${h} Z`} fill={primary} />
          <path
            d={`M0 ${h} C 14 ${h - 14}, 55 ${h - 12}, 79 ${h - 29} C 91 ${h - 37}, 96 ${h - 45}, ${w} ${h - 55} L${w} ${h - 50} C 96 ${h - 40}, 91 ${h - 32}, 79 ${h - 24} C 55 ${h - 8}, 14 ${h - 10}, 0 ${h} Z`}
            fill={primary}
          />
        </g>
      )}

      {themeId === 'tech-corners' && (
        <g>
          <path d="M0 0 L15 0 C 14 19, 9 28, 0 36 Z" fill={secondary} />
          <path d="M0 0 L11 0 C 10 15, 6 22, 0 29 Z" fill={primary} />
          <rect x="16" y="0" width="54" height="4.2" rx="2.1" fill={primary} />
          <line x1="0" y1="2.1" x2={w} y2="2.1" stroke={dark} strokeWidth="0.8" />
          <polygon points="0,0 26,0 0,24" fill={dark} />

          {role === 'divider' && (
            <>
              <rect x="0" y={h * 0.36} width={w} height={h * 0.24} fill={dark} fillOpacity="0.08" />
              <rect x="12" y={h * 0.36} width="26" height="1.5" fill={primary} />
            </>
          )}

          <path d={`M${w} ${h} L${w - 15} ${h} C ${w - 14} ${h - 19}, ${w - 9} ${h - 28}, ${w} ${h - 36} Z`} fill={secondary} />
          <path d={`M${w} ${h} L${w - 11} ${h} C ${w - 10} ${h - 15}, ${w - 6} ${h - 22}, ${w} ${h - 29} Z`} fill={primary} />
          <rect x="30" y={h - 4.2} width="54" height="4.2" rx="2.1" fill={primary} />
          <line x1="0" y1={h - 2.1} x2={w} y2={h - 2.1} stroke={dark} strokeWidth="0.8" />
          <polygon points={`${w},${h} ${w - 26},${h} ${w},${h - 24}`} fill={dark} />
        </g>
      )}

      {themeId === 'corporate-wave' && (
        <g>
          <path d={`M0 0 L${w} 0 L${w} 9 C 56 8, 26 12, 0 24 Z`} fill={primary} />
          <path d={`M0 0 L${w} 0 L${w} 30 C 62 3, 24 14, 0 32 Z`} fill={secondary} />
          <path d={`M0 0 L66 0 C 44 7, 20 12, 0 25 Z`} fill={primary} />

          {role === 'divider' && (
            <>
              <rect x="0" y={h * 0.35} width={w} height={h * 0.25} fill={secondary} fillOpacity="0.09" />
              <line x1="0" y1={h * 0.35} x2={w} y2={h * 0.35} stroke={primary} strokeWidth="1" />
              <line x1="0" y1={h * 0.60} x2={w} y2={h * 0.60} stroke={primary} strokeWidth="1" />
            </>
          )}

          <path d={`M${w} ${h} L0 ${h} L0 ${h - 9} C 44 ${h - 8}, 74 ${h - 12}, ${w} ${h - 24} Z`} fill={primary} />
          <path d={`M${w} ${h} L0 ${h} L0 ${h - 30} C 38 ${h - 3}, 76 ${h - 14}, ${w} ${h - 32} Z`} fill={secondary} />
          <path d={`M${w} ${h} L34 ${h} C 56 ${h - 7}, 80 ${h - 12}, ${w} ${h - 25} Z`} fill={primary} />
        </g>
      )}

      {/* Minimal content wireframe lines to show safe-area proportion */}
      {role === 'cover' ? (
        <g fill={dark} fillOpacity="0.22">
          <rect x="14" y="54" width="52" height="5" rx="1" />
          <rect x="14" y="63" width="38" height="3" rx="1" fill={primary} fillOpacity="0.45" />
          <rect x="14" y="72" width="24" height="2" rx="1" />
        </g>
      ) : (
        <g fill="#94a3b8" fillOpacity="0.28">
          <rect x="14" y="34" width="40" height="3" rx="1" fill={dark} fillOpacity="0.22" />
          <rect x="14" y="42" width="70" height="1.8" rx="0.9" />
          <rect x="14" y="47" width="66" height="1.8" rx="0.9" />
          <rect x="14" y="52" width="58" height="1.8" rx="0.9" />
        </g>
      )}
    </svg>
  )
}
