import * as React from "react"
import { Tabs as TabsPrimitive } from "@base-ui/react/tabs"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"

// Motion (Xyne edit). With `animated` (the default), one Base UI Tabs.Indicator per list slides
// to the active tab and draws its look (fill, raised pill or underline), and panels slide in from
// the side the user moved towards. `animated={false}` keeps the static active styles on the tabs;
// `animatePanels={false}` keeps the sliding indicator but swaps panels instantly.
// prefers-reduced-motion turns every transition off.
const TabsAnimatedContext = React.createContext(true)

// No gap between the list and the panels (Xyne edit; shadcn adds gap-2): every dashboard screen
// spaces its own tab row, and a row without panels would otherwise get empty space under it.
// A page that wants one adds gap-2 to Tabs or mt-2 to TabsContent.
function Tabs({
  className,
  orientation = "horizontal",
  animated = true,
  animatePanels = true,
  ...props
}: TabsPrimitive.Root.Props & {
  /** Slide the active indicator and the panels. Off: static active styles, no motion. */
  animated?: boolean
  /** With `animated`, also slide the panels. Off: only the indicator moves; panels swap instantly. */
  animatePanels?: boolean
}) {
  return (
    <TabsAnimatedContext.Provider value={animated}>
      <TabsPrimitive.Root
        data-slot="tabs"
        orientation={orientation}
        data-animated={animated ? "" : undefined}
        data-animate-panels={animated && animatePanels ? "" : undefined}
        className={cn(
          "group/tabs flex data-horizontal:flex-col data-animate-panels:grid data-animate-panels:data-horizontal:grid-rows-[auto_1fr] data-animate-panels:data-vertical:grid-cols-[auto_1fr] data-animate-panels:data-horizontal:overflow-x-clip data-animate-panels:data-vertical:overflow-y-clip",
          className
        )}
        {...props}
      />
    </TabsAnimatedContext.Provider>
  )
}

// The list scrolls sideways when the tabs don't fit (scrollbar hidden) and centers only when they
// do (justify-center-safe). Everything a tab draws (focus ring, line bar) stays inside the tab, so
// the scroll area never clips it; this is how Radix Themes and MUI handle it.
// Sizes match the Button's heights (xs 24, sm 28, default 32, lg 36, xl 40). The default size
// follows the channel header's tabs: 10px from the edge to the content (9px padding inside the
// 1px border), 14px icons 8px from the label, 14px medium text tracked -0.28px. Each size sets
// CSS variables on the list; tabs read them through plain classes (h-(--tabs-h), px-(--tabs-px)),
// so a host's own px-4 or h-9 on a tab still wins.
const tabsListVariants = cva(
  "group/tabs-list relative inline-flex w-fit max-w-full items-center justify-center-safe overflow-x-auto rounded-lg text-muted-foreground [scrollbar-width:none] [&::-webkit-scrollbar]:hidden group-data-vertical/tabs:flex-col data-[variant=line]:rounded-none",
  {
    variants: {
      variant: {
        // No track, so no corners: a rounded list would clip an overflowing tab to a curve.
        default: "gap-0.5 rounded-none bg-transparent",
        enclosed: "bg-muted p-[3px]",
        line: "gap-1 bg-transparent",
      },
      size: {
        xs: "[--tabs-h:1.5rem] [--tabs-inner-h:1.125rem] [--tabs-px:0.5rem] [--tabs-px-icon:0.375rem] [--tabs-text:0.75rem] [--tabs-gap:0.25rem] [--tabs-icon:0.75rem] [--tabs-tracking:normal] [--tabs-radius:--theme(--radius-md)]",
        sm: "[--tabs-h:1.75rem] [--tabs-inner-h:1.375rem] [--tabs-px:0.625rem] [--tabs-px-icon:0.5rem] [--tabs-text:0.8rem] [--tabs-gap:0.375rem] [--tabs-icon:0.875rem] [--tabs-tracking:normal] [--tabs-radius:--theme(--radius-md)]",
        default:
          "[--tabs-h:2rem] [--tabs-inner-h:1.625rem] [--tabs-px:0.5625rem] [--tabs-px-icon:0.5625rem] [--tabs-text:0.875rem] [--tabs-gap:0.5rem] [--tabs-icon:0.875rem] [--tabs-tracking:-0.0175rem] [--tabs-radius:--theme(--radius-lg)]",
        lg: "[--tabs-h:2.25rem] [--tabs-inner-h:1.875rem] [--tabs-px:0.875rem] [--tabs-px-icon:0.75rem] [--tabs-text:0.875rem] [--tabs-gap:0.5rem] [--tabs-icon:1rem] [--tabs-tracking:normal] [--tabs-radius:--theme(--radius-lg)]",
        xl: "[--tabs-h:2.5rem] [--tabs-inner-h:2.125rem] [--tabs-px:1rem] [--tabs-px-icon:0.875rem] [--tabs-text:0.875rem] [--tabs-gap:0.5rem] [--tabs-icon:1rem] [--tabs-tracking:normal] [--tabs-radius:--theme(--radius-lg)]",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

// The sliding indicator's look per variant. Applied by variant (not through group selectors) so
// a host's plain classes in indicatorClassName merge and win.
const tabsIndicatorVariants = cva(
  "pointer-events-none absolute top-0 left-0 h-(--active-tab-height) w-(--active-tab-width) translate-x-(--active-tab-left) translate-y-(--active-tab-top) transition-[translate,width,height] duration-200 ease-in-out motion-reduce:transition-none",
  {
    variants: {
      variant: {
        default: "rounded-(--tabs-radius) bg-accent",
        enclosed:
          "rounded-md bg-background shadow-sm dark:border dark:border-input dark:bg-input/30",
        line: "bg-primary group-data-horizontal/tabs:top-auto group-data-horizontal/tabs:bottom-0 group-data-horizontal/tabs:h-0.5 group-data-horizontal/tabs:translate-y-0 group-data-vertical/tabs:left-auto group-data-vertical/tabs:right-0 group-data-vertical/tabs:w-0.5 group-data-vertical/tabs:translate-x-0",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function TabsList({
  className,
  variant = "default",
  size = "default",
  indicatorClassName,
  children,
  ...props
}: TabsPrimitive.List.Props &
  VariantProps<typeof tabsListVariants> & {
    /** Classes for the sliding indicator, e.g. to match a tab shape a host changed. */
    indicatorClassName?: string
  }) {
  const animated = React.useContext(TabsAnimatedContext)
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      data-variant={variant}
      data-size={size}
      className={cn(tabsListVariants({ variant, size }), className)}
      {...props}
    >
      {animated && (
        <TabsPrimitive.Indicator
          data-slot="tabs-indicator"
          className={cn(tabsIndicatorVariants({ variant }), indicatorClassName)}
        />
      )}
      {children}
    </TabsPrimitive.List>
  )
}

function TabsTrigger({ className, ...props }: TabsPrimitive.Tab.Props) {
  return (
    <TabsPrimitive.Tab
      data-slot="tabs-trigger"
      className={cn(
        "relative inline-flex h-(--tabs-h) flex-1 items-center justify-center gap-(--tabs-gap) rounded-(--tabs-radius) border border-transparent px-(--tabs-px) text-(length:--tabs-text) font-medium tracking-(--tabs-tracking) whitespace-nowrap text-muted-foreground transition-all group-data-vertical/tabs:w-full group-data-vertical/tabs:flex-none group-data-vertical/tabs:justify-start hover:text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 has-data-[icon=inline-end]:pr-(--tabs-px-icon) has-data-[icon=inline-start]:pl-(--tabs-px-icon) aria-disabled:pointer-events-none aria-disabled:opacity-50 dark:text-muted-foreground dark:hover:text-foreground group-data-[variant=enclosed]/tabs-list:data-active:shadow-sm group-data-[variant=line]/tabs-list:data-active:shadow-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-(--tabs-icon)",
        "group-data-[variant=default]/tabs-list:hover:bg-muted/60 group-data-[variant=default]/tabs-list:data-active:bg-accent group-data-[variant=default]/tabs-list:data-active:text-accent-foreground dark:group-data-[variant=default]/tabs-list:data-active:border-transparent dark:group-data-[variant=default]/tabs-list:data-active:bg-accent dark:group-data-[variant=default]/tabs-list:data-active:text-accent-foreground",
        "group-data-[variant=enclosed]/tabs-list:h-(--tabs-inner-h) group-data-[variant=enclosed]/tabs-list:rounded-md",
        "group-data-[variant=line]/tabs-list:bg-transparent group-data-[variant=line]/tabs-list:data-active:bg-transparent dark:group-data-[variant=line]/tabs-list:data-active:border-transparent dark:group-data-[variant=line]/tabs-list:data-active:bg-transparent",
        // animated: the indicator draws the active look, so the active tab paints none of its own
        "group-data-animated/tabs:group-data-[variant=default]/tabs-list:data-active:bg-transparent dark:group-data-animated/tabs:group-data-[variant=default]/tabs-list:data-active:bg-transparent group-data-animated/tabs:group-data-[variant=enclosed]/tabs-list:data-active:bg-transparent group-data-animated/tabs:group-data-[variant=enclosed]/tabs-list:data-active:shadow-none dark:group-data-animated/tabs:group-data-[variant=enclosed]/tabs-list:data-active:border-transparent dark:group-data-animated/tabs:group-data-[variant=enclosed]/tabs-list:data-active:bg-transparent group-data-animated/tabs:after:hidden",
        "data-active:bg-background data-active:text-foreground dark:data-active:border-input dark:data-active:bg-input/30 dark:data-active:text-foreground",
        "after:absolute after:bg-primary after:opacity-0 after:transition-opacity group-data-horizontal/tabs:after:inset-x-0 group-data-horizontal/tabs:after:bottom-0 group-data-horizontal/tabs:after:h-0.5 group-data-vertical/tabs:after:inset-y-0 group-data-vertical/tabs:after:right-0 group-data-vertical/tabs:after:w-0.5 group-data-[variant=line]/tabs-list:data-active:after:opacity-100",
        className
      )}
      {...props}
    />
  )
}

function TabsContent({ className, ...props }: TabsPrimitive.Panel.Props) {
  return (
    <TabsPrimitive.Panel
      data-slot="tabs-content"
      className={cn(
        "flex-1 text-sm outline-none",
        // animated: panels share one grid cell, so the outgoing and incoming panel overlap while
        // they slide (Base UI keeps the outgoing one mounted until its transition ends). Motion
        // follows Base UI's animated-panels demo: half the panel's size towards where the user
        // moved, opacity 175ms ease, movement 350ms cubic-bezier(0.22, 1, 0.36, 1), the root
        // clipping along the slide axis. Reduced motion keeps the crossfade and drops the slide.
        "group-data-animate-panels/tabs:col-start-1 group-data-animate-panels/tabs:row-start-2 group-data-animate-panels/tabs:data-vertical:col-start-2 group-data-animate-panels/tabs:data-vertical:row-start-1",
        "group-data-animate-panels/tabs:[transition:opacity_175ms_ease,translate_350ms_cubic-bezier(0.22,1,0.36,1)] group-data-animate-panels/tabs:motion-reduce:[transition:opacity_175ms_ease]",
        "group-data-animate-panels/tabs:data-starting-style:opacity-0 group-data-animate-panels/tabs:data-ending-style:opacity-0",
        "group-data-animate-panels/tabs:motion-safe:data-starting-style:data-[activation-direction=right]:translate-x-1/2 group-data-animate-panels/tabs:motion-safe:data-starting-style:data-[activation-direction=left]:-translate-x-1/2 group-data-animate-panels/tabs:motion-safe:data-starting-style:data-[activation-direction=down]:translate-y-1/2 group-data-animate-panels/tabs:motion-safe:data-starting-style:data-[activation-direction=up]:-translate-y-1/2",
        "group-data-animate-panels/tabs:motion-safe:data-ending-style:data-[activation-direction=right]:-translate-x-1/2 group-data-animate-panels/tabs:motion-safe:data-ending-style:data-[activation-direction=left]:translate-x-1/2 group-data-animate-panels/tabs:motion-safe:data-ending-style:data-[activation-direction=down]:-translate-y-1/2 group-data-animate-panels/tabs:motion-safe:data-ending-style:data-[activation-direction=up]:translate-y-1/2",
        className
      )}
      {...props}
    />
  )
}

export { Tabs, TabsList, TabsTrigger, TabsContent, tabsListVariants, tabsIndicatorVariants }
