/**
 * Token names @xyne/ui components rely on.
 *
 * Hosts own the values (they paste src/styles/tokens.css into their CSS and
 * edit it); the package owns these names. scripts/check-tokens.mjs fails a
 * host whose CSS doesn't define every name here in every theme.
 *
 * Add a name when a component starts using it, and add it to tokens.css in
 * the same change. Each value says what uses the token.
 */
export const REQUIRED_TOKENS = {
  "--color-background": "page surface; outline Button fill",
  "--color-foreground": "default text; hover text on outline and ghost Buttons",
  "--color-primary": "default Button fill; link Button text",
  "--color-primary-foreground": "default Button text",
  "--color-secondary": "secondary Button fill",
  "--color-secondary-foreground": "secondary Button text",
  "--color-muted": "outline and ghost Button hover fill",
  "--color-muted-foreground": "quiet text",
  "--color-accent": "highlighted rows and items",
  "--color-accent-foreground": "text on accent",
  "--color-popover": "Toaster surface",
  "--color-popover-foreground": "Toaster text",
  "--color-destructive": "destructive Button tint and text; invalid state",
  "--color-border": "outline Button border; default border color",
  "--color-input": "form control borders",
  "--color-ring": "focus ring on every control",
  "--color-action-primary": "reacted reaction Toggle border",
  "--color-status-success": "success Badge tint and text",
  "--color-status-scheduled": "info Badge tint and text",
  "--color-status-failure": "error Badge tint and text",
  "--radius-sm": "small corners",
  "--radius-md": "xs and sm Button corners",
  "--radius-lg": "Button corners",
} as const satisfies Record<string, string>;

export type RequiredToken = keyof typeof REQUIRED_TOKENS;
