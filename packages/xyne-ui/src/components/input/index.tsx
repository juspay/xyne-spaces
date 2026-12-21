import * as React from "react"
import { Input as InputPrimitive } from "@base-ui/react/input"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"
import { EyeOff, EyeOn } from "@xyne/icons"

import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@xyne/ui/components/input-group"

// input.tsx is shadcn's generated file with three documented Xyne edits:
// - a size set on the package Button's height scale (xs h-6, sm h-7, default h-8, lg h-9, xl h-10). Only the
//   height changes: corners, padding and text stay stock at every size (sizing rule A, 21 Dec). The native
//   `size` attribute (a character count) is replaced by this prop;
// - a quieter focus ring, ring-2 at 10% (stock: ring-3 at 50%), and a ring-2 invalid ring in its stock
//   colour. A text field keeps :focus-visible the whole time someone types, so a strong ring would sit on it
//   throughout. Textarea carries the same edit; Button, Select and the other controls keep stock's ring;
// - a show/hide button on every type="password" field (21 Dec), built from the stock InputGroup: the field
//   becomes an InputGroup with an end InputGroupButton (EyeOn/EyeOff). `revealable={false}` opts out. In this
//   mode `className` styles the group (the box you see); every other prop goes to the <input>. The <input>
//   carries `data-password` in both states, so a host can tell it holds a password whatever its type;
//   `revealButtonProps` passes a host's attributes (e.g. analytics) to the button; as a function of the revealed
//   state, so a host's event label can follow the state as it did with its own toggle.

const inputVariants = cva(
  "w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 py-1 text-base transition-colors outline-none file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/10 disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30 dark:disabled:bg-input/80 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40",
  {
    variants: {
      size: {
        xs: "h-6",
        sm: "h-7",
        default: "h-8",
        lg: "h-9",
        xl: "h-10",
      },
    },
    defaultVariants: {
      size: "default",
    },
  }
)

type InputSize = NonNullable<VariantProps<typeof inputVariants>["size"]>

type InputProps = Omit<React.ComponentProps<"input">, "size"> &
  VariantProps<typeof inputVariants> & {
    /** Only for type="password": show the button that reveals what was typed. On by default. */
    revealable?: boolean
    /** Only for type="password": extra props for the show/hide button, e.g. a host's data-track-* attributes,
     * or a function of whether the value is revealed that returns them. Its label, pressed state and handlers
     * stay the Input's. */
    revealButtonProps?: RevealButtonProps | ((revealed: boolean) => RevealButtonProps) | undefined
  }

type RevealButtonProps = Omit<
  React.ComponentProps<typeof InputGroupButton>,
  "type" | "size" | "children" | "onClick" | "onMouseDown"
> &
  Partial<Record<`data-${string}`, string>>

// The group draws the box in password mode, so it takes the field's height; the eye button fits inside it.
const passwordGroupHeights: Record<InputSize, string> = {
  xs: "h-6",
  sm: "h-7",
  default: "h-8",
  lg: "h-9",
  xl: "h-10",
}
const revealButtonSizes: Record<InputSize, string> = {
  xs: "size-5 [&_svg:not([class*='size-'])]:size-3.5",
  sm: "",
  default: "",
  lg: "",
  xl: "",
}

function Input({
  className,
  type,
  size = "default",
  revealable = true,
  revealButtonProps,
  ...props
}: InputProps) {
  // Inside an InputGroup the site owns the addons, so a password control there stays a plain field.
  const inGroup =
    (props as { "data-slot"?: string })["data-slot"] === "input-group-control"
  if (type === "password" && revealable && !inGroup) {
    return (
      <PasswordInput
        className={className}
        size={size}
        revealButtonProps={revealButtonProps}
        {...props}
      />
    )
  }
  return (
    <InputPrimitive
      type={type}
      data-slot="input"
      data-size={size}
      className={cn(inputVariants({ size }), className)}
      {...props}
    />
  )
}

function PasswordInput({
  className,
  size = "default",
  ref,
  id,
  disabled,
  revealButtonProps,
  ...props
}: Omit<InputProps, "type" | "revealable">) {
  const [shown, setShown] = React.useState(false)
  const inputRef = React.useRef<HTMLInputElement | null>(null)
  const selection = React.useRef<[number | null, number | null] | null>(null)
  const autoId = React.useId()
  const inputId = id ?? autoId
  const fieldSize: InputSize = size ?? "default"
  const buttonProps = typeof revealButtonProps === "function" ? revealButtonProps(shown) : revealButtonProps

  const setRefs = React.useCallback(
    (node: HTMLInputElement | null) => {
      inputRef.current = node
      if (typeof ref === "function") ref(node)
      else if (ref) ref.current = node
    },
    [ref]
  )

  // Changing the type resets the selection, so put it back when the field kept focus. Chrome rebuilds the
  // field's text editor at its next layout and would reset the selection again, so layout is forced first.
  React.useLayoutEffect(() => {
    const saved = selection.current
    const el = inputRef.current
    selection.current = null
    if (saved && el && el.ownerDocument.activeElement === el) {
      void el.offsetHeight
      el.setSelectionRange(saved[0], saved[1])
    }
  }, [shown])

  // A revealed password goes back to type="password" before its form submits, so browsers never store it as
  // plain text. The DOM is changed at once (the submit is under way); state follows.
  React.useEffect(() => {
    const form = inputRef.current?.form
    if (!shown || !form) return
    const hide = () => {
      if (inputRef.current) inputRef.current.type = "password"
      setShown(false)
    }
    form.addEventListener("submit", hide, true)
    return () => form.removeEventListener("submit", hide, true)
  }, [shown])

  const toggle = () => {
    const el = inputRef.current
    if (el && el.ownerDocument.activeElement === el) {
      selection.current = [el.selectionStart, el.selectionEnd]
    }
    setShown((value) => !value)
  }

  return (
    <InputGroup
      data-size={fieldSize}
      className={cn(passwordGroupHeights[fieldSize], className)}
    >
      <InputGroupInput
        ref={setRefs}
        id={inputId}
        type={shown ? "text" : "password"}
        size={fieldSize}
        disabled={disabled}
        data-password=""
        {...props}
      />
      <InputGroupAddon align="inline-end">
        <InputGroupButton
          {...buttonProps}
          size="icon-xs"
          className={cn(revealButtonSizes[fieldSize], buttonProps?.className)}
          aria-label="Show password"
          aria-pressed={shown}
          aria-controls={inputId}
          disabled={disabled}
          // A pointer press keeps focus (and the caret) in the field; a keyboard press stays on the button.
          onMouseDown={(event) => event.preventDefault()}
          onClick={toggle}
        >
          {shown ? <EyeOff /> : <EyeOn />}
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  )
}

export { Input, inputVariants }
