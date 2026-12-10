import React, { useEffect, useRef } from 'react';
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  MouseSensor,
  PointerSensor,
  TouchSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
} from '@dnd-kit/core';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical } from 'lucide-react';
import { cn } from '../../../utils/classNames';
import { globalClickTracker } from '../../../services/Analytics/globalClickTracker';
import type { Canvas } from '../Canvas.types';

const channelCanvasCollisionDetection: CollisionDetection = args => {
  const pointerCollisions = pointerWithin(args);
  return pointerCollisions.length > 0 ? pointerCollisions : closestCenter(args);
};

/**
 * Whole-row drags start after a few pixels and every folder row is a target, so the
 * nearest-target fallback would move a canvas dropped outside the list. Only a target
 * under the pointer counts.
 */
const rowDragCollisionDetection: CollisionDetection = args => pointerWithin(args);

interface ChannelCanvasMoveDndProviderProps {
  children: React.ReactNode;
  onMoveCanvas?: ((canvas: Canvas, folderId: string | null) => void | Promise<void>) | undefined;
  /** Rows drag by themselves (DraggableCanvasRow) rather than by a grip. */
  dragWholeRow?: boolean;
}

export const ChannelCanvasMoveDndProvider: React.FC<ChannelCanvasMoveDndProviderProps> = ({
  children,
  onMoveCanvas,
  dragWholeRow = false,
}) => {
  const isMovingRef = useRef(false);
  // Grip: pointer or keyboard. Whole row: with a mouse a drag starts after a few pixels,
  // so a click still opens the canvas; on touch after a short hold, so a swipe still
  // scrolls. (Whole rows have no keyboard drag; only the grip does.)
  const pointerSensor = useSensor(PointerSensor, { activationConstraint: { distance: 6 } });
  const keyboardSensor = useSensor(KeyboardSensor);
  const mouseSensor = useSensor(MouseSensor, { activationConstraint: { distance: 6 } });
  const touchSensor = useSensor(TouchSensor, {
    activationConstraint: { delay: 250, tolerance: 5 },
  });
  const sensors = useSensors(
    ...(dragWholeRow ? [mouseSensor, touchSensor] : [pointerSensor, keyboardSensor]),
  );

  const handleDragEnd = (event: DragEndEvent): void => {
    if (!event.over || !onMoveCanvas || isMovingRef.current) return;

    const canvas = event.active.data.current?.['canvas'] as Canvas | undefined;
    const targetFolderId = event.over.data.current?.['folderId'] as string | null | undefined;
    if (!canvas || targetFolderId === undefined || (canvas.folderId ?? null) === targetFolderId) {
      return;
    }

    isMovingRef.current = true;
    // Whole rows carry no click label (a click on one isn't a drag), so log the move here.
    if (dragWholeRow) {
      globalClickTracker.trackManualEvent('CANVAS', 'DRAG_CHANNEL_CANVAS', undefined, {
        toFolder: targetFolderId !== null,
      });
    }
    void Promise.resolve(onMoveCanvas(canvas, targetFolderId)).finally(() => {
      isMovingRef.current = false;
    });
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={
        dragWholeRow ? rowDragCollisionDetection : channelCanvasCollisionDetection
      }
      onDragEnd={handleDragEnd}
    >
      {children}
    </DndContext>
  );
};

interface ChannelCanvasDropTargetProps {
  id: string;
  folderId: string | null;
  disabled?: boolean;
  children: (isOver: boolean) => React.ReactNode;
}

export const ChannelCanvasDropTarget: React.FC<ChannelCanvasDropTargetProps> = ({
  id,
  folderId,
  disabled = false,
  children,
}) => {
  const { isOver, setNodeRef } = useDroppable({
    id,
    data: { folderId },
    disabled,
  });

  return <div ref={setNodeRef}>{children(isOver)}</div>;
};

interface DraggableChannelCanvasProps {
  canvas: Canvas;
  disabled?: boolean;
  children: (dragHandle: React.ReactNode) => React.ReactNode;
}

export const DraggableChannelCanvas: React.FC<DraggableChannelCanvasProps> = ({
  canvas,
  disabled = false,
  children,
}) => {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: `channel-canvas:${canvas.id}`,
    data: { canvas },
    disabled,
  });

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform) }}
      className={cn(isDragging && 'relative z-50 opacity-70')}
    >
      {children(
        disabled ? null : (
          <button
            type='button'
            className='flex touch-none shrink-0 cursor-grab items-center justify-center rounded p-0.5 text-muted-foreground hover:bg-muted active:cursor-grabbing'
            aria-label={`Move ${canvas.title || 'Untitled canvas'}`}
            title='Drag to move canvas'
            onClick={event => event.stopPropagation()}
            data-track-category='CANVAS'
            data-track-name='DRAG_CHANNEL_CANVAS'
            {...attributes}
            {...listeners}
          >
            <GripVertical className='size-4' />
          </button>
        ),
      )}
    </div>
  );
};

interface DraggableCanvasRowProps {
  canvas: Canvas;
  disabled?: boolean;
  children: React.ReactNode;
}

/** A canvas row that drags by itself (no grip) onto a folder. Use with dragWholeRow. */
export const DraggableCanvasRow: React.FC<DraggableCanvasRowProps> = ({
  canvas,
  disabled = false,
  children,
}) => {
  const { listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: `channel-canvas:${canvas.id}`,
    data: { canvas },
    disabled,
  });

  // The click that ends a drag lands on the row; it mustn't also open the canvas.
  const justDraggedRef = useRef(false);
  useEffect(() => {
    if (isDragging) {
      justDraggedRef.current = true;
      return undefined;
    }
    const timer = setTimeout(() => {
      justDraggedRef.current = false;
    }, 0);
    return (): void => clearTimeout(timer);
  }, [isDragging]);

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform) }}
      className={cn(isDragging && 'relative z-50 cursor-grabbing opacity-70')}
      // Mouse and touch starters only: the dragWholeRow provider has no keyboard sensor, so
      // keys pressed on the row's own buttons never start a drag.
      {...(disabled ? {} : listeners)}
      onClickCapture={event => {
        if (!justDraggedRef.current) return;
        justDraggedRef.current = false;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      {children}
    </div>
  );
};

interface ChannelCanvasRowDropTargetProps {
  canvas: Canvas;
  disabled?: boolean;
  children: React.ReactNode;
}

/**
 * A canvas row inside a folder as a drop target: a canvas dropped on it from anywhere
 * else moves into this row's folder, as dropping on the folder header does. Dropping
 * on a row of its own folder does nothing.
 */
export const ChannelCanvasRowDropTarget: React.FC<ChannelCanvasRowDropTargetProps> = ({
  canvas,
  disabled = false,
  children,
}) => {
  const folderId = canvas.folderId ?? null;
  const { isOver, setNodeRef, active } = useDroppable({
    id: `channel-canvas-slot:${canvas.id}`,
    data: { folderId },
    disabled,
  });
  const activeCanvas = active?.data.current?.['canvas'] as Canvas | undefined;
  const fromElsewhere = !!activeCanvas && (activeCanvas.folderId ?? null) !== folderId;

  return (
    <div ref={setNodeRef} className={cn(isOver && fromElsewhere && 'rounded-md bg-accent')}>
      {children}
    </div>
  );
};
