import { X } from 'lucide-react';
import type { FC } from 'react';
import { BaseEdge, EdgeLabelRenderer, getBezierPath, type EdgeProps } from 'reactflow';
import { Button } from '@/components/ui/Button';

export interface FlowPlanEdgeData {
  onDelete?: () => void;
}

/** Removable parent edge; derived entry/exit edges omit `onDelete`. */
export const FlowPlanEdge: FC<EdgeProps<FlowPlanEdgeData>> = ({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  markerEnd,
  style,
  data,
}) => {
  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  });

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        {...(markerEnd ? { markerEnd } : {})}
        {...(style ? { style } : {})}
      />
      {data?.onDelete && (
        <EdgeLabelRenderer>
          <Button
            variant='ghost'
            size='iconSm'
            type='button'
            data-track-category='flow_plan_editor'
            data-track-name='delete_edge'
            title='Delete connection'
            aria-label='Delete connection'
            onClick={event => {
              event.stopPropagation();
              data.onDelete?.();
            }}
            className='flex items-center justify-center rounded-full size-4'
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
              pointerEvents: 'all',
            }}
          >
            <X className='size-2.5' size={10} />
          </Button>
        </EdgeLabelRenderer>
      )}
    </>
  );
};
