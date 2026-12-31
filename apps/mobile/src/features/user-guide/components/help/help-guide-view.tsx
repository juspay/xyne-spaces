import { memo, type ReactElement, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE, cssVar } from '@/src/design-system';
import {
  AlertGlyph,
  IdeaGlyph,
  PlayCircleGlyph,
  ThumbsDownGlyph,
  ThumbsUpGlyph,
} from '@/src/ui/icons';
import { cn } from '@/src/utils/cn';
import { haptics } from '@/src/utils/haptics';

import { GUIDE_CATEGORY_BY_ID } from '../../categories';
import type { GuideStep } from '../../types';
import { PLATFORM_LABELS } from '../guide-chips';
import { GuideStepText } from '../guide-step-text';
import type { UserGuideDetailViewProps } from '../user-guide-detail-view';
import {
  HELP_CARD_RADIUS,
  HELP_GROUP_GAP,
  HELP_ROW_GAP,
  HELP_ROW_PADDING_X,
  HELP_STEP_NUMBER_SIZE,
  HELP_TITLE_INSET_X,
} from './help-constants';
import { GuideList, HelpCard } from './help-rows';

const BUTTON_HEIGHT = 48;
const FEEDBACK_BUTTON_SIZE = 40;
const STEP_PADDING_Y = 14;
/** A step's hairline starts under its words, past the number. */
const STEP_TEXT_INSET = HELP_ROW_PADDING_X + HELP_STEP_NUMBER_SIZE + 12;

function toGuideStep(step: string | GuideStep): GuideStep {
  return typeof step === 'string' ? { text: step } : step;
}

type ButtonProps = {
  label: string;
  icon?: ReactNode;
  onPress: () => void;
  primary?: boolean;
  accessibilityLabel?: string;
};

/** A full-width pill: the accent for the page's one action, white otherwise. */
function HelpButton({
  label,
  icon,
  onPress,
  primary = false,
  accessibilityLabel,
}: ButtonProps): ReactElement {
  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={accessibilityLabel ?? label}
      onPress={() => {
        void haptics.buttonTap();
        onPress();
      }}
      className={cn(
        'flex-row items-center justify-center rounded-full px-5 active:opacity-pressed',
        primary ? 'bg-spaces-accent' : 'bg-spaces-background',
      )}
      style={styles.button}
    >
      {icon}
      <Text
        numberOfLines={1}
        className={cn(
          'shrink text-body font-spaces-semibold',
          primary ? 'text-spaces-accent-foreground' : 'text-spaces-foreground',
        )}
      >
        {label}
      </Text>
    </Pressable>
  );
}

type NoteProps = { kind: 'tip' | 'caution'; text: string };

/** A tinted box under the steps: a tip, or something to be careful of. */
function HelpNote({ kind, text }: NoteProps): ReactElement {
  const isTip = kind === 'tip';
  const color = useCSSVariable(
    cssVar(isTip ? 'info-soft-foreground' : 'warning-soft-foreground'),
  ) as string;
  const Glyph = isTip ? IdeaGlyph : AlertGlyph;

  return (
    <View
      className={cn('flex-row', isTip ? 'bg-spaces-info-soft' : 'bg-spaces-warning-soft')}
      style={styles.note}
    >
      <Glyph size={ICON_SIZE.md} color={color} />
      <Text className='flex-1 text-body-sm font-spaces-normal' style={{ color }}>
        <Text className='font-spaces-semibold'>{isTip ? 'Tip ' : 'Careful '}</Text>
        {text}
      </Text>
    </View>
  );
}

/**
 * One guide, given as props like the classic page: where it sits, its title
 * and what it's for, a way to try it, its steps in a card, a tip or caution,
 * related guides, and whether it helped.
 */
export const HelpGuideView = memo(function HelpGuideView({
  guide,
  position,
  related,
  feedback,
  onTryIt,
  onWatchVideo,
  onOpenGuide,
  onFeedback,
  onReportIssue,
  onBrowseAll,
}: UserGuideDetailViewProps): ReactElement {
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  const muted = useCSSVariable(cssVar('muted')) as string;
  const accentText = useCSSVariable(cssVar('accent-soft-foreground')) as string;
  const fill = useCSSVariable(cssVar('fill')) as string;

  if (!guide) {
    return (
      <View style={styles.missing}>
        <Text className='text-center text-h3 font-spaces-semibold text-spaces-foreground'>
          This guide is not available
        </Text>
        <Text className='mt-1 text-center text-body-sm font-spaces-normal text-spaces-muted'>
          It may have moved, or it covers a feature your workspace has not turned on.
        </Text>
        <View style={styles.missingAction}>
          <HelpButton label='Browse all guides' onPress={onBrowseAll} />
        </View>
      </View>
    );
  }

  const steps = guide.steps.map(toGuideStep);
  const where =
    GUIDE_CATEGORY_BY_ID[guide.category].title +
    (position && position.total > 1 ? ` · ${position.index} of ${position.total}` : '');

  return (
    <>
      <View style={styles.heading}>
        <Text className='text-body-sm font-spaces-medium text-spaces-muted'>{where}</Text>
        <Text
          accessibilityRole='header'
          className='mt-1 text-h2 font-spaces-semibold text-spaces-foreground'
        >
          {guide.title}
        </Text>
        <Text className='mt-1.5 text-body font-spaces-normal text-spaces-muted'>
          {guide.tagline}
        </Text>
      </View>

      {guide.tryIt || guide.videoUrl ? (
        <View style={styles.actions}>
          {guide.tryIt ? (
            <HelpButton
              primary
              label={guide.tryIt.label}
              accessibilityLabel={`Try it: ${guide.tryIt.label}`}
              onPress={onTryIt}
            />
          ) : null}
          {guide.videoUrl ? (
            <HelpButton
              label='Watch the video'
              icon={<PlayCircleGlyph size={ICON_SIZE.md} color={foreground} />}
              onPress={onWatchVideo}
            />
          ) : null}
        </View>
      ) : null}

      <HelpCard title='Steps' dividerInset={STEP_TEXT_INSET}>
        {steps.map((step, index) => (
          <View
            key={`${guide.id}-${index}`}
            className='flex-row items-start'
            style={styles.step}
            accessibilityLabel={`Step ${index + 1} of ${steps.length}`}
          >
            <View
              className='items-center justify-center rounded-full bg-spaces-accent-soft'
              style={styles.number}
            >
              <Text className='text-body-xs font-spaces-semibold text-spaces-accent-soft-foreground'>
                {index + 1}
              </Text>
            </View>
            <View className='min-w-0 flex-1'>
              {step.platform ? (
                <View
                  className='self-start rounded-full'
                  style={[styles.platform, { backgroundColor: fill }]}
                >
                  <Text className='text-body-xs font-spaces-medium text-spaces-muted'>
                    {`${PLATFORM_LABELS[step.platform]} only`}
                  </Text>
                </View>
              ) : null}
              <GuideStepText
                text={step.text}
                color={foreground}
                fontSize={16}
                lineHeight={23}
                className='font-spaces-normal'
              />
            </View>
          </View>
        ))}
      </HelpCard>

      {guide.tip ? <HelpNote kind='tip' text={guide.tip} /> : null}
      {guide.caution ? <HelpNote kind='caution' text={guide.caution} /> : null}

      {related.length > 0 ? (
        <GuideList title='Related' guides={related} onOpen={onOpenGuide} />
      ) : null}

      <HelpCard>
        <View key='feedback' className='flex-row items-center' style={styles.feedback}>
          <Text className='flex-1 text-h4 font-spaces-medium text-spaces-foreground'>
            {feedback ? 'Thanks for telling us' : 'Was this helpful?'}
          </Text>
          {(['yes', 'no'] as const).map(answer => {
            const selected = feedback === answer;
            const Glyph = answer === 'yes' ? ThumbsUpGlyph : ThumbsDownGlyph;
            return (
              <Pressable
                key={answer}
                accessibilityRole='button'
                accessibilityLabel={answer === 'yes' ? 'Yes, helpful' : 'No, not helpful'}
                accessibilityState={{ selected }}
                hitSlop={4}
                onPress={() => onFeedback(answer)}
                className={cn(
                  'items-center justify-center rounded-full active:opacity-pressed',
                  selected ? 'bg-spaces-accent-soft' : null,
                )}
                style={[styles.feedbackButton, selected ? null : { backgroundColor: fill }]}
              >
                <Glyph size={ICON_SIZE.md} color={selected ? accentText : muted} />
              </Pressable>
            );
          })}
        </View>
      </HelpCard>

      <Pressable
        accessibilityRole='button'
        accessibilityLabel='Still stuck? Report an issue'
        onPress={onReportIssue}
        className='self-center active:opacity-pressed'
        style={styles.report}
      >
        <Text className='text-body-sm font-spaces-normal text-spaces-muted'>
          Still stuck? <Text className='font-spaces-medium text-spaces-link'>Report an issue</Text>
        </Text>
      </Pressable>
    </>
  );
});

const styles = StyleSheet.create({
  heading: { paddingTop: 8, paddingHorizontal: HELP_TITLE_INSET_X },
  actions: { paddingTop: 20, gap: 8 },
  button: { height: BUTTON_HEIGHT, gap: 8 },
  step: {
    paddingHorizontal: HELP_ROW_PADDING_X,
    paddingVertical: STEP_PADDING_Y,
    columnGap: 12,
  },
  number: { width: HELP_STEP_NUMBER_SIZE, height: HELP_STEP_NUMBER_SIZE },
  platform: { paddingHorizontal: 8, paddingVertical: 2, marginBottom: 6 },
  note: {
    marginTop: 12,
    padding: 14,
    gap: 10,
    borderRadius: HELP_CARD_RADIUS,
  },
  feedback: {
    paddingLeft: HELP_ROW_PADDING_X,
    paddingRight: 12,
    paddingVertical: 10,
    gap: HELP_ROW_GAP / 2,
  },
  feedbackButton: { width: FEEDBACK_BUTTON_SIZE, height: FEEDBACK_BUTTON_SIZE },
  report: { marginTop: HELP_GROUP_GAP, paddingHorizontal: 8, paddingVertical: 4 },
  missing: { paddingTop: 80, paddingHorizontal: 24 },
  missingAction: { marginTop: 20 },
});
