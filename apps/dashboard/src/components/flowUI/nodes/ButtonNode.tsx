import React from 'react';
import { Spinner } from '@xyne/icons';
import { useFlow } from '../FlowContext';
import { toast } from 'sonner';
import { cn } from '../../../utils/classNames';
import {
  CARD_DESTRUCTIVE_BUTTON,
  CARD_PRIMARY_BUTTON,
  CARD_SECONDARY_BUTTON,
} from './cardPrimitives';
import type { FlowComponent } from '@xyne/shared';

interface ButtonNodeProps {
  node: FlowComponent;
  children?: React.ReactNode;
}

export const ButtonNode: React.FC<ButtonNodeProps> = ({ node }) => {
  const props = node.props as
    | {
        label: string;
        variant?: 'primary' | 'secondary' | 'destructive' | 'ghost' | 'outline';
        size?: 'sm' | 'md' | 'lg';
        icon?: string;
        url?: string;
        action?: { id: string };
      }
    | undefined;

  const { executeAction, validateAllFields, isSubmitting, state } = useFlow();

  const url = props?.url;
  const isLinkButton = !!url && /^https?:\/\//i.test(url);

  const handleClick = () => {
    if (isLinkButton) {
      window.open(url, '_blank', 'noopener,noreferrer');
      return;
    }
    void (async () => {
      const action = (node.props as { action?: Parameters<typeof executeAction>[0] }).action;
      if (!action) return;

      // For submit actions, validate all fields first
      if (action.type === 'submit') {
        const isValid = validateAllFields();
        if (!isValid) {
          toast.error('Please fill in all required fields');
          return;
        }
      }

      await executeAction(action);
    })();
  };

  // Evaluate disabled condition
  const isDisabled = (): boolean => {
    if (isSubmitting || state.loadingComponentIds.length > 0) return true;
    if (node.disabled === true) return true;
    if (typeof node.disabled === 'string') {
      const key = node.disabled.replace('values.', '');
      return !!state.values[key];
    }
    return false;
  };

  const className =
    props?.variant === 'primary'
      ? CARD_PRIMARY_BUTTON
      : props?.variant === 'destructive'
        ? CARD_DESTRUCTIVE_BUTTON
        : CARD_SECONDARY_BUTTON;

  return (
    <button
      type='button'
      onClick={handleClick}
      data-track-category='flowUI'
      data-track-name='CLICK_FLOW_BUTTON'
      disabled={isDisabled()}
      className={cn(className, 'self-start')}
    >
      {isSubmitting && <Spinner size={14} className='animate-spin' />}
      {buttonLabel(props?.label)}
    </button>
  );
};

const LEADING_SYMBOLS = /^[\u2190-\u21FF\u2700-\u27BF\p{Extended_Pictographic}\uFE0F\s]+/u;

function buttonLabel(label: string | undefined): string {
  if (!label) return 'Button';
  return label.replace(LEADING_SYMBOLS, '') || label;
}
