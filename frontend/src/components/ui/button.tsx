import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium ring-offset-background transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary/90",
        destructive: "bg-destructive text-destructive-foreground hover:bg-destructive/90",
        outline: "border border-input bg-background hover:bg-accent hover:text-accent-foreground",
        secondary: "bg-secondary text-secondary-foreground hover:bg-secondary/80",
        ghost: "hover:bg-accent hover:text-accent-foreground",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        default: "h-10 min-h-[44px] sm:min-h-10 px-4 py-2",
        sm: "h-9 min-h-[44px] sm:min-h-9 rounded-md px-3",
        lg: "h-11 min-h-[44px] rounded-md px-8",
        icon: "h-10 w-10 min-h-[44px] min-w-[44px] sm:min-h-10 sm:min-w-10",
      },
      // Спокойный вид второстепенной кнопки (аудит 29.11.2026, st-06): серая
      // заливка без обводки. Выключается, когда кнопку красит вызывающий
      // (см. Button ниже), — иначе вариант `calm:` перебил бы его цвета.
      calm: {
        true: "",
        false: "",
      },
    },
    compoundVariants: [
      {
        variant: "outline",
        calm: true,
        class: "calm:border-transparent calm:bg-control calm:hover:bg-control/70 calm:hover:text-foreground",
      },
    ],
    defaultVariants: {
      variant: "default",
      size: "default",
      calm: true,
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

/** Свой фон или цвет рамки у кнопки — значит, её красит вызывающий. */
const PAINTED =
  /(?:^|\s)(?:[\w-]+:)*(?:bg-|border-(?:primary|destructive|red|rose|amber|yellow|emerald|green|blue|orange|white|black|zinc|neutral|slate|gray|sky|violet|purple|pink|teal|cyan|lime|indigo|fuchsia|stone))/;

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, calm, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    // Поле выбора (combobox) — это поле ввода, а не кнопка: вид как у Input.
    const keepCalm = calm ?? (props.role !== "combobox" && !PAINTED.test(className ?? ""));
    return <Comp className={cn(buttonVariants({ variant, size, calm: keepCalm, className }))} ref={ref} {...props} />;
  },
);
Button.displayName = "Button";

export { Button, buttonVariants };
