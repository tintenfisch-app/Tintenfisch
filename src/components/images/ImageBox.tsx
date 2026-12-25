import type { PointerEvent } from 'react'
import type { Highlight } from '@/types/protocol.ts'
import { useImagesStore, type ImageChoice } from '@/stores/imagesStore.ts'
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

export function ImageBox({
  frame,
  choice,
  selected,
  editable,
  multiMovable = false,
  cssScale,
}: {
  frame: Highlight
  choice: ImageChoice
  selected: boolean
  editable: boolean
  multiMovable?: boolean
  cssScale: number
}) {
  const images = useImagesStore()

  function drag(reshape: Reshape, isMove = false) {
    return (event: PointerEvent<HTMLElement>) => {
      if (event.button !== 0) return
      if (isMove && (event.ctrlKey || event.metaKey)) {
        event.preventDefault()
        event.stopPropagation()
        images.toggleChoice(choice)
        return
      }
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
      className={`image-box absolute origin-top-left border ${selected ? (draggable ? 'pointer-events-auto cursor-move border-selection outline-2 outline-selection/30' : 'pointer-events-none border-selection outline-2 outline-selection/30') : 'pointer-events-none border-dashed border-edit-outline'}`}
      style={placement(frame, cssScale)}
      onPointerDown={draggable ? drag(moved, true) : undefined}
      onMouseDown={draggable ? (event) => event.stopPropagation() : undefined}
      aria-label={selected ? 'Selected image' : undefined}
    >
      {interactive && <span className={RESIZE_HANDLE} aria-label="Resize image" onPointerDown={drag(resized, false)} />}
    </div>
  )
}
