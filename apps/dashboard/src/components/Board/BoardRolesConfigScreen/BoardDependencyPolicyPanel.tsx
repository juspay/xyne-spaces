import { useEffect, useState, type ReactElement } from 'react';
import { toast } from 'sonner';
import { dependencyPolicy, type BoardDependencyPolicy } from '@xyne/shared';
import { Switch } from '../../ui/Switch';
import Button from '../../ui/Button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/Select';
import { useZero } from '../../../hooks/useZero';
import { mutators } from '../../../zero/mutators';

interface Props {
  boardId: string;
  /** The board's metadata blob; the policy is read from `dependencyPolicy`. */
  metadata: unknown;
  stages: ReadonlyArray<{ id: string; name: string; sequenceNumber: number }>;
}

/**
 * Board-level rules for dependencies: whether new ones start hard, which stages are hard gates
 * whatever an individual dependency says, and whether automations pass soft gates. Hard wins:
 * a board rule can only make a dependency stricter, never softer.
 */
export const BoardDependencyPolicyPanel = ({ boardId, metadata, stages }: Props): ReactElement => {
  const zero = useZero();
  const [policy, setPolicy] = useState<BoardDependencyPolicy>(() => dependencyPolicy(metadata));
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setPolicy(dependencyPolicy(metadata));
  }, [metadata]);

  const save = async (next: BoardDependencyPolicy): Promise<void> => {
    const previous = policy;
    setPolicy(next);
    setSaving(true);
    try {
      const res = await zero.mutate(
        mutators.board.updateDependencyPolicy({ boardId, policy: next, timestamp: Date.now() }),
      ).server;
      if (res.type === 'error') {
        setPolicy(previous);
        toast.error('Failed to update dependency rules', {
          description: res.error.message || 'You do not have permission to modify this board.',
          duration: 5000,
        });
      }
    } catch (error) {
      setPolicy(previous);
      toast.error('Failed to update dependency rules', {
        description: error instanceof Error ? error.message : 'An unexpected error occurred.',
        duration: 5000,
      });
    } finally {
      setSaving(false);
    }
  };

  const toggleStage = (stageId: string): void => {
    const set = new Set(policy.hardGateStageIds);
    if (set.has(stageId)) set.delete(stageId);
    else set.add(stageId);
    void save({ ...policy, hardGateStageIds: [...set] });
  };

  return (
    <div
      className='flex flex-col gap-4 px-4 py-3 border-b border-border flex-shrink-0'
      data-testid='board-dependency-policy'
    >
      <div className='min-w-0'>
        <h3 className='text-sm font-medium text-foreground mb-0.5'>Dependencies</h3>
        <p className='text-xs text-muted-foreground leading-[1.5]'>
          Rules for tickets that depend on other tickets. A hard dependency refuses the move; a soft
          one asks for a reason. These rules can only make dependencies stricter.
        </p>
      </div>

      <div className='flex items-center justify-between gap-4'>
        <div className='min-w-0'>
          <p className='text-sm text-foreground'>Treat every dependency on this board as hard</p>
          <p className='text-xs text-muted-foreground'>
            Even ones created as soft. Only a workspace admin can then move a ticket past one.
          </p>
        </div>
        <Switch
          checked={policy.defaultStrength === 'HARD'}
          onCheckedChange={value =>
            void save({ ...policy, defaultStrength: value ? 'HARD' : 'SOFT' })
          }
          disabled={saving}
          aria-label='Treat every dependency as hard'
          id='dependency-default-hard-toggle'
        />
      </div>

      <div className='flex flex-col gap-2'>
        <p className='text-sm text-foreground'>Hard-gate these stages</p>
        <p className='text-xs text-muted-foreground'>
          A dependency that gates one of these stages is hard, whatever its own setting.
        </p>
        <div className='flex flex-wrap gap-2'>
          {[...stages]
            .sort((a, b) => a.sequenceNumber - b.sequenceNumber)
            .map(stage => {
              const on = policy.hardGateStageIds.includes(stage.id);
              return (
                <Button
                  key={stage.id}
                  size='sm'
                  variant={on ? 'default' : 'outline'}
                  disabled={saving}
                  aria-pressed={on}
                  onClick={() => toggleStage(stage.id)}
                >
                  {stage.name}
                </Button>
              );
            })}
        </div>
      </div>

      <div className='flex items-center justify-between gap-4'>
        <div className='min-w-0'>
          <p className='text-sm text-foreground'>Automations meeting a soft dependency</p>
          <p className='text-xs text-muted-foreground'>
            Proceed records the reason &ldquo;automation&rdquo;. Stop leaves the ticket where it is.
            A hard dependency always stops an automation.
          </p>
        </div>
        <Select
          value={policy.automationOnSoftGate}
          onValueChange={value =>
            void save({ ...policy, automationOnSoftGate: value as 'PROCEED' | 'STOP' })
          }
          disabled={saving}
        >
          <SelectTrigger size='sm' aria-label='Automations meeting a soft dependency'>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='PROCEED'>Proceed</SelectItem>
            <SelectItem value='STOP'>Stop</SelectItem>
          </SelectContent>
        </Select>
      </div>
    </div>
  );
};
