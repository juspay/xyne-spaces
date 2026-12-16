"use client"

import { cn } from "cn"
import { useTheme } from "next-themes"
import { Toaster as Sonner, type ToasterProps } from "sonner"
import { AlertCircle, AlertTriangle, CheckTickCircle, InformationCircle, Spinner } from "@xyne/icons"

const Toaster = ({ className, ...props }: ToasterProps) => {
  const { theme = "system" } = useTheme()

  return (
    <Sonner
      theme={theme as NonNullable<ToasterProps["theme"]>}
      className={cn(
        "toaster group [--normal-bg:--theme(--color-popover)]! [--normal-text:--theme(--color-popover-foreground)]! [--normal-border:--theme(--color-border)]! [--border-radius:--theme(--radius-lg)]!",
        className
      )}
      icons={{
        success: (
          <CheckTickCircle className="size-4" />
        ),
        info: (
          <InformationCircle className="size-4" />
        ),
        warning: (
          <AlertTriangle className="size-4" />
        ),
        error: (
          <AlertCircle className="size-4" />
        ),
        loading: (
          <Spinner className="size-4 animate-spin" />
        ),
      }}
      toastOptions={{
        classNames: {
          toast: "cn-toast",
        },
      }}
      {...props}
    />
  )
}

export { Toaster }
