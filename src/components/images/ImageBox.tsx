import type { MouseEvent, PointerEvent } from 'react'
import type { Highlight } from '@/types/protocol.ts'
import { TextBlocks } from '@/lib/TextBlocks.ts'
import { useEditingStore } from '@/stores/editingStore.ts'
import { AREA_TIER_FACTOR, BACKGROUND_SHARE, useImagesStore, type ImageChoice } from '@/stores/imagesStore.ts'
import { RESIZE_HANDLE } from '@/components/ui/controlStyles.ts'

const SMALLEST = 8

type Reshape = (start: Highlight, dx: number, dy: number) => Highlight

const moved: Reshape = (start, dx, dy) => ({ ...start, x: start.x + dx, y: start.y + dy })

const resized: Reshape = (start, dx, dy) => {
  const along = dx * Math.cos(start.angle) + dy * Math.sin(start.angle)
  const down = -dx * Math.sin(start.angle) + dy * Math.cos(start.angle)
  const factor = Math.max((start.width + along) / start.width, (start.height + down) / start.height, SMALLEST / Math.min(start.width, start.height))
  return { ...start, width: start.width * factor, height: start.height * factor }
}

function placement(frame: Highlight, cssScale: number) {
  return {
    left: `${frame.x * cssScale}px`,
    top: `${frame.y * cssScale}px`,
    width: `${frame.width * cssScale}px`,
    height: `${frame.height * cssScale}px`,
    transform: frame.angle === 0 ? '' : `rotate(${frame.angle}rad)`,
  }
}

function pagePoint(element: HTMLElement, clientX: number, clientY: number, cssScale: number) {
  const layer = element.parentElement ?? element
  const bounds = layer.getBoundingClientRect()
  return {
    x: (clientX - bounds.left) / cssScale,
    y: (clientY - bounds.top) / cssScale,
    pageArea: (bounds.width * bounds.height) / cssScale ** 2,
  }
}

export function ImageBox({
  frame,
  choice,
  selected,
  focused = false,
  editable,
  multiMovable = false,
  textBlocks,
  cssScale,
}: {
  frame: Highlight
  choice: ImageChoice
  selected: boolean
  focused?: boolean
  editable: boolean
  multiMovable?: boolean
  textBlocks?: readonly Highlight[]
  cssScale: number
}) {
  const images = useImagesStore()

  function passThroughIfCovered(event: MouseEvent<HTMLElement> | PointerEvent<HTMLElement>): boolean {
    if (focused || event.ctrlKey || event.metaKey) return false
    const box = event.currentTarget.closest<HTMLElement>('.image-box')
    if (!box) return false
    const { x, y, pageArea } = pagePoint(box, event.clientX, event.clientY, cssScale)
    if (event.altKey) {
      event.preventDefault()
      event.stopPropagation()
      images.cycleAt(choice.pageId, x, y)
      return true
    }
    const above = images.imageAboveAt(choice.pageId, choice.index, x, y, pageArea)
    if (above !== null) {
      event.preventDefault()
      event.stopPropagation()
      images.select({ pageId: choice.pageId, index: above })
      if (event.detail >= 2) void images.focus({ pageId: choice.pageId, index: above })
      return true
    }
    const textHit = textBlocks ? TextBlocks.smallestAt(textBlocks, x, y) : null
    if (textHit) {
      const imageArea = frame.width * frame.height
      const textArea = Math.max(1, textHit.width) * Math.max(1, textHit.height)
      const isBackground = imageArea >= pageArea * BACKGROUND_SHARE
      if (isBackground || imageArea >= textArea * AREA_TIER_FACTOR) {
        event.preventDefault()
        event.stopPropagation()
        images.select(null)
        void useEditingStore.getState().begin(choice.pageId, x, y)
        return true
      }
    }
    return false
  }

  function drag(reshape: Reshape, isMove = false) {
    return (event: PointerEvent<HTMLElement>) => {
      if (event.button !== 0) return
      if (isMove && (event.ctrlKey || event.metaKey)) {
        event.preventDefault()
        event.stopPropagation()
        images.toggleChoice(choice)
        return
      }
      if (isMove && passThroughIfCovered(event)) return
      event.preventDefault()
      event.stopPropagation()
      const handle = event.currentTarget
      const box = handle.closest<HTMLElement>('.image-box')
      handle.setPointerCapture(event.pointerId)
      const origin = { x: event.clientX, y: event.clientY }
      let last = frame
      const follow = (moving: globalThis.PointerEvent) => {
        last = reshape(frame, (moving.clientX - origin.x) / cssScale, (moving.clientY - origin.y) / cssScale)
        if (box) Object.assign(box.style, placement(last, cssScale))
      }
      const release = () => {
        handle.removeEventListener('pointermove', follow)
        handle.removeEventListener('pointerup', release)
        if (last !== frame) {
          if (isMove && multiMovable) {
            void images.nudgeSelected(last.x - frame.x, last.y - frame.y)
          } else {
            void images.move(choice, last)
          }
        }
      }
      handle.addEventListener('pointermove', follow)
      handle.addEventListener('pointerup', release)
    }
  }

  const interactive = selected && editable
  const draggable = selected && (editable || multiMovable)
  return (
    <div
      className={`image-box absolute origin-top-left border ${selected ? (draggable ? `${focused ? 'z-20 border-2 shadow-sm ' : ''}pointer-events-auto cursor-move border-selection outline-2 outline-selection/30` : 'pointer-events-none border-selection outline-2 outline-selection/30') : 'pointer-events-none border-dashed border-edit-outline'}`}
      style={placement(frame, cssScale)}
      onPointerDown={draggable ? drag(moved, true) : undefined}
      onMouseDown={
        draggable
          ? (event) => {
              if (passThroughIfCovered(event)) return
              event.stopPropagation()
            }
          : undefined
      }
      onDoubleClick={
        draggable
          ? (event) => {
              if (passThroughIfCovered(event)) return
              event.preventDefault()
              event.stopPropagation()
              void images.focus(choice)
            }
          : undefined
      }
      title={interactive ? (focused ? 'Brought forward for editing' : 'Double-click to bring forward for editing') : undefined}
      aria-label={selected ? (focused ? 'Focused image' : 'Selected image') : undefined}
    >
      {interactive && <span className={RESIZE_HANDLE} aria-label="Resize image" onPointerDown={drag(resized, false)} />}
    </div>
  )
}
