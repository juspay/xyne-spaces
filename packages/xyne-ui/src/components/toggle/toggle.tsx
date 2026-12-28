import { Toggle as TogglePrimitive } from "@base-ui/react/toggle"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"

// toggle.tsx is shadcn's generated file with three documented Xyne edits:
// - classes read tokens through --theme(), never var() (the stock sm radius read var(--radius-md));
// - the package Button's size set: xs and xl, and the square icon sizes icon-xs to icon-xl, copied from
//   Button so a Toggle and a Button of the same size name are the same box;
// - a lone Toggle rests in muted text and takes ink on hover and when pressed (TOGGLE_STATES below). It is
//   kept out of toggleVariants so ToggleGroup, which shares the variants, keeps its own look.
// - variant="reaction", for emoji reaction chips only (reactionToggleVariants below). Also kept out of
//   toggleVariants: its pressed state wears the theme's action-colour border, which a ToggleGroup segment
//   does not, so "reaction" must not become a legal ToggleGroup variant.

const toggleVariants = cva(
  "group/toggle inline-flex items-center justify-center gap-1 rounded-lg text-sm font-medium whitespace-nowrap transition-all outline-none hover:bg-muted hover:text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 aria-pressed:bg-muted data-[state=on]:bg-muted dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-transparent",
        outline: "border border-input bg-transparent hover:bg-muted",
      },
      size: {
        default:
          "h-8 min-w-8 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
        xs: "h-6 min-w-6 rounded-[min(--theme(--radius-md),10px)] px-2 text-xs has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-7 min-w-7 rounded-[min(--theme(--radius-md),12px)] px-2.5 text-[0.8rem] has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-9 min-w-9 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
        xl: "h-10 min-w-10 gap-2 px-4 has-data-[icon=inline-end]:pr-3 has-data-[icon=inline-start]:pl-3",
        icon: "size-8",
        "icon-xs":
          "size-6 rounded-[min(--theme(--radius-md),10px)] [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-7 rounded-[min(--theme(--radius-md),12px)]",
        "icon-lg": "size-9",
        "icon-xl": "size-10 [&_svg:not([class*='size-'])]:size-5",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

// Rest, hover and pressed text for a lone Toggle: muted at rest like a Tab, ink on hover (from the variants)
// and when pressed. Focus and motion stay stock: the 3px ring in the ring colour and the 150ms transition.
const TOGGLE_STATES = "text-muted-foreground aria-pressed:text-foreground"

// Emoji reaction chips (variant="reaction"): ink text at every state. Not reacted: a pill on the muted fill
// with the accent on hover; at the icon sizes (an emoji alone, in a toolbar) it keeps the Toggle's square
// corners and rests transparent, like the buttons around it. Reacted (aria-pressed): the neutral accent fill
// with a border in the theme's action colour (--color-action-primary: green in Classic, blue in Midnight),
// and accent/80 on hover; these are the chip's original tokens, not the coral primary. The focus ring's
// border replaces the action-colour one, so the fill is what still says "reacted". A disabled (read-only)
// chip keeps its look and its pointer events, so its tooltip of reactors still opens, but gets no hover.
const reactionToggleVariants = cva(
  "border border-transparent text-foreground hover:text-foreground enabled:cursor-pointer aria-pressed:border-action-primary aria-pressed:bg-accent enabled:aria-pressed:hover:bg-accent/80 focus-visible:aria-pressed:border-ring disabled:pointer-events-auto disabled:cursor-default disabled:opacity-100",
  {
    variants: {
      size: {
        default: "rounded-4xl bg-muted enabled:hover:bg-accent",
        xs: "rounded-4xl bg-muted enabled:hover:bg-accent",
        sm: "rounded-4xl bg-muted enabled:hover:bg-accent",
        lg: "rounded-4xl bg-muted enabled:hover:bg-accent",
        xl: "rounded-4xl bg-muted enabled:hover:bg-accent",
        icon: "bg-transparent enabled:hover:bg-accent",
        "icon-xs": "bg-transparent enabled:hover:bg-accent",
        "icon-sm": "bg-transparent enabled:hover:bg-accent",
        "icon-lg": "bg-transparent enabled:hover:bg-accent",
        "icon-xl": "bg-transparent enabled:hover:bg-accent",
      },
    },
    defaultVariants: {
      size: "default",
    },
  }
)

type ToggleVariant = NonNullable<VariantProps<typeof toggleVariants>["variant"]> | "reaction"

function Toggle({
  className,
  variant = "default",
  size = "default",
  ...props
}: TogglePrimitive.Props &
  Omit<VariantProps<typeof toggleVariants>, "variant"> & { variant?: ToggleVariant | null }) {
  const reaction = variant === "reaction"
  return (
    <TogglePrimitive
      data-slot="toggle"
      className={cn(
        TOGGLE_STATES,
        toggleVariants({ variant: reaction ? "default" : variant, size }),
        reaction && reactionToggleVariants({ size }),
        className
      )}
      {...props}
    />
  )
}

export { Toggle, toggleVariants }
