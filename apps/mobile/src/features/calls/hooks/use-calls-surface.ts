import { useIsDark, type SemanticRole } from '@/src/design-system';

type CallsSurface = {
  isDark: boolean;
  /** The page's role, for chrome that frosts over it. */
  pageRole: SemanticRole;
  /** Class for the page behind the list. */
  page: string;
  /** Class for a card on that page. */
  card: string;
};

/**
 * Calls is a plain page in dark and a page of grouped cards in light, like
 * Settings: grey behind, white cards. Dark keeps its cards a step lighter than
 * the page, and earlier calls sit straight on it.
 *
 * Whole class names, not built ones: the class scanner only sees literals.
 */
export function useCallsSurface(): CallsSurface {
  const isDark = useIsDark();
  return isDark
    ? {
        isDark,
        pageRole: 'background',
        page: 'bg-spaces-background',
        card: 'bg-spaces-surface',
      }
    : {
        isDark,
        pageRole: 'background-secondary',
        page: 'bg-spaces-background-secondary',
        card: 'bg-spaces-background',
      };
}
