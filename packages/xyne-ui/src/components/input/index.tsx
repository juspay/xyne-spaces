import * as React from "react"
import { Input as InputPrimitive } from "@base-ui/react/input"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"

// input.tsx is shadcn's generated file with two documented Xyne edits:
// - a size set on the package Button's height scale (xs h-6, sm h-7, default h-8, lg h-9, xl h-10). Only the
//   height changes: corners, padding and text stay stock at every size (sizing rule A, 21 Dec). The native
//   `size` attribute (a character count) is replaced by this prop;
// - a quieter focus ring, ring-2 at 10% (stock: ring-3 at 50%), and a ring-2 invalid ring in its stock
//   colour. A text field keeps :focus-visible the whole time someone types, so a strong ring would sit on it
//   throughout. Textarea carries the same edit; Button, Select and the other controls keep stock's ring.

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

function Input({
  className,
  type,
  size = "default",
  ...props
}: Omit<React.ComponentProps<"input">, "size"> & VariantProps<typeof inputVariants>) {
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

export { Input, inputVariants }
