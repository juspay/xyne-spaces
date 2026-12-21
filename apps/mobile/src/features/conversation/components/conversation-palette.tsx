import { createContext, useContext, useMemo, type ReactElement, type ReactNode } from 'react';
import type { MarkdownStyle } from 'react-native-enriched-markdown';
import { useCSSVariable } from 'uniwind';

import { FONTS } from '@/src/design-system';
import { useChatRenderTokens } from '@/src/features/chat/v2/components/chat/message-row';
import type { ChatRenderTokens } from '@/src/theme/chatRenderTokens';

import {
  CODE_BLOCK_FONT_SIZE,
  CODE_BLOCK_LINE_HEIGHT,
  CODE_BLOCK_PADDING,
  CODE_BLOCK_RADIUS,
  RENDERER_BUBBLE_PADDING,
} from '../constants/message-rows';
import type { CodeTokenKind } from '../model/code-block';
import { flatBodyWidth } from '../model/row-estimate';
import { colorOf } from '../model/token-color';

type ConversationPalette = {
  foreground: string;
  muted: string;
  /** Hairlines and quiet fills inside a row's cards. */
  subtle: string;
  surface: string;
  /** Icons and words drawn over a photo or video. */
  accentForeground: string;
  mention: string;
  mentionSurface: string;
  mentionSelf: string;
  mentionSelfSurface: string;
  /** The "Read more" link under a folded message. */
  readMore: string;
  /** The screen's own background, whatever the rows sit on. */
  background: string;
  /** What the rows sit on, for anything that fades into it. */
  rowBackground: string;
  /** A code block in the words: the row's own surface inside a hairline (Figma "Code / Block"). */
  codeBlock: MarkdownStyle['codeBlock'];
  /** A code frame's syntax colours, by token. */
  syntax: Record<CodeTokenKind, string>;
  widthInset: number;
  canReact: boolean;
};

const PaletteContext = createContext<ConversationPalette | null>(null);

/**
 * The spaces colours the shared message renderers read, resolved once for the
 * screen so a row pays a context read instead of a CSS-variable subscription.
 */
export function ConversationPaletteProvider({
  children,
  widthInset: ownWidthInset,
  canReact: ownCanReact,
  raised = false,
  rowBackground: ownRowBackground,
}: {
  children: ReactNode;
  /**
   * How much narrower than the window the screen's rows are (the hold menu's
   * side insets). Omitted, a nested provider keeps its parent's, else 0.
   */
  widthInset?: number;
  /**
   * Whether the user may react here (a joined conversation); false hides the rows'
   * add-reaction pill. Omitted, a nested provider keeps its parent's, else true.
   */
  canReact?: boolean;
  /** The rows sit on the raised surface (the hold menu's lifted copy) rather than the screen. */
  raised?: boolean;
  /** What the rows sit on, when it is neither (the lit row's fill); wins over `raised`. */
  rowBackground?: string | undefined;
}): ReactElement {
  const parent = useContext(PaletteContext);
  const widthInset = ownWidthInset ?? parent?.widthInset ?? 0;
  const canReact = ownCanReact ?? parent?.canReact ?? true;
  const [
    foregroundToken,
    mutedToken,
    subtleToken,
    surfaceToken,
    accentForegroundToken,
    mentionToken,
    mentionSurfaceToken,
    mentionSelfToken,
    mentionSelfSurfaceToken,
    readMoreToken,
    backgroundToken,
    surfaceRaisedToken,
    outlineToken,
    keywordToken,
    stringToken,
    functionToken,
    typeToken,
  ] = useCSSVariable([
    '--color-spaces-foreground',
    '--color-spaces-muted',
    '--color-spaces-subtle',
    '--color-spaces-surface',
    '--color-spaces-accent-foreground',
    '--color-spaces-info-soft-foreground',
    '--color-spaces-info-soft',
    '--color-spaces-warning-soft-foreground',
    '--color-spaces-warning-soft',
    '--color-spaces-link',
    '--color-spaces-background',
    '--color-spaces-overlay',
    '--color-spaces-border',
    '--color-spaces-syntax-keyword',
    '--color-spaces-syntax-string',
    '--color-spaces-syntax-function',
    '--color-spaces-syntax-type',
  ]);
  const foreground = colorOf(foregroundToken);
  const muted = colorOf(mutedToken);
  const subtle = colorOf(subtleToken);
  const surface = colorOf(surfaceToken);
  const accentForeground = colorOf(accentForegroundToken);
  const mention = colorOf(mentionToken);
  const mentionSurface = colorOf(mentionSurfaceToken);
  const mentionSelf = colorOf(mentionSelfToken);
  const mentionSelfSurface = colorOf(mentionSelfSurfaceToken);
  const readMore = colorOf(readMoreToken);
  const background = colorOf(backgroundToken);
  const surfaceRaised = colorOf(surfaceRaisedToken);
  const outline = colorOf(outlineToken);
  const keyword = colorOf(keywordToken);
  const string = colorOf(stringToken);
  const fn = colorOf(functionToken);
  const type = colorOf(typeToken);
  const rowBackground = ownRowBackground ?? (raised ? surfaceRaised : background);

  const palette = useMemo(
    () => ({
      foreground,
      muted,
      subtle,
      surface,
      accentForeground,
      mention,
      mentionSurface,
      mentionSelf,
      mentionSelfSurface,
      readMore,
      background,
      rowBackground,
      codeBlock: {
        fontFamily: FONTS.mono,
        fontSize: CODE_BLOCK_FONT_SIZE,
        lineHeight: CODE_BLOCK_LINE_HEIGHT,
        color: foreground,
        backgroundColor: rowBackground,
        borderColor: outline,
        borderWidth: 1,
        borderRadius: CODE_BLOCK_RADIUS,
        padding: CODE_BLOCK_PADDING,
      },
      // Figma colours numbers as types, and comments in Text/Low.
      syntax: {
        plain: foreground,
        keyword,
        string,
        number: type,
        function: fn,
        type,
        comment: muted,
      },
      widthInset,
      canReact,
    }),
    [
      foreground,
      muted,
      subtle,
      surface,
      accentForeground,
      mention,
      mentionSurface,
      mentionSelf,
      mentionSelfSurface,
      readMore,
      background,
      rowBackground,
      outline,
      keyword,
      string,
      fn,
      type,
      widthInset,
      canReact,
    ],
  );

  return <PaletteContext.Provider value={palette}>{children}</PaletteContext.Provider>;
}

/** The screen's resolved colours; only for parts that render inside a conversation screen. */
export function useConversationPalette(): ConversationPalette {
  const palette = useContext(PaletteContext);
  if (!palette) throw new Error('useConversationPalette needs a ConversationPaletteProvider');
  return palette;
}

/** What the rows sit on; undefined outside the conversation screens. */
export function useConversationRowBackground(): string | undefined {
  return useContext(PaletteContext)?.rowBackground;
}

/** Whether the rows may offer reacting; true outside the conversation screens. */
export function useConversationCanReact(): boolean {
  return useContext(PaletteContext)?.canReact ?? true;
}

/** The flat body's width: the window, less the screen's inset and the row's own chrome. */
export function useConversationBodyWidth(): number {
  const { windowWidth } = useChatRenderTokens();
  const widthInset = useContext(PaletteContext)?.widthInset ?? 0;
  return flatBodyWidth(windowWidth - widthInset);
}

/** The flat tokens, per list tokens and palette: built once and shared by every row. */
const flatTokensCache = new WeakMap<
  ChatRenderTokens,
  WeakMap<ConversationPalette, ChatRenderTokens>
>();

/**
 * The list's render tokens, re-coloured for the flat layout and re-measured for
 * a body that has no bubble. Without a palette (a row rendered outside the
 * conversation screens) the tokens pass through untouched.
 *
 * The base is the list's own tokens, provided below the palette, so the result
 * is cached on the pair rather than built in the provider.
 */
export function useConversationRenderTokens(): ChatRenderTokens {
  const base = useChatRenderTokens();
  const palette = useContext(PaletteContext);
  if (!palette) return base;
  let byPalette = flatTokensCache.get(base);
  if (!byPalette) {
    byPalette = new WeakMap();
    flatTokensCache.set(base, byPalette);
  }
  let tokens = byPalette.get(palette);
  if (!tokens) {
    tokens = flatTokens(base, palette);
    byPalette.set(palette, tokens);
  }
  return tokens;
}

/** The words are in Inter, as the name and time over them are. */
const BODY_FONTS = { regular: FONTS.normal, medium: FONTS.medium, bold: FONTS.bold } as const;

function flatTokens(base: ChatRenderTokens, palette: ConversationPalette): ChatRenderTokens {
  return {
    ...base,
    bodyFonts: BODY_FONTS,
    foreground: palette.foreground,
    foregroundMuted: palette.muted,
    mutedForeground: palette.muted,
    rootTextUser: palette.foreground,
    rootTextOther: palette.foreground,
    rootMetaUser: palette.muted,
    rootAccentUser: palette.mention,
    linkColor: palette.mention,
    linkColorUser: palette.mention,
    actionPrimaryColor: palette.mention,
    cardBg: palette.surface,
    // Own forwarded / replied-to-thread blocks; the classic ones derive from the bubble colour.
    embeddedBgUser: palette.surface,
    embeddedTitleUser: palette.foreground,
    embeddedMutedUser: palette.muted,
    inlineContentMaxWidth:
      flatBodyWidth(base.windowWidth - palette.widthInset) + RENDERER_BUBBLE_PADDING,
    mentionPalette: {
      otherBg: palette.mentionSurface,
      otherText: palette.mention,
      currentOtherBg: palette.mentionSurface,
      currentOtherText: palette.mention,
      mentionedYouBg: palette.mentionSelfSurface,
      mentionedYouText: palette.mentionSelf,
      currentSelfBg: palette.mentionSelfSurface,
      currentSelfText: palette.mentionSelf,
    },
  };
}
