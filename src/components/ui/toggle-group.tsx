import * as React from "react";
import * as ToggleGroupPrimitive from "@radix-ui/react-toggle-group";
import { type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";
import { toggleVariants } from "@/components/ui/toggle";
import { SEG_GROUP, SEG_ITEM, SEG_OFF } from "@/components/ui/segmented";

/**
 * A single-choice filter (All / Owe money / ...), drawn as the shared segmented switch. `variant` and
 * `size` are still accepted so older calls compile, but every group looks the same.
 */
const ToggleGroup = React.forwardRef<
  React.ElementRef<typeof ToggleGroupPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof ToggleGroupPrimitive.Root> & VariantProps<typeof toggleVariants>
>(({ className, variant: _variant, size: _size, children, ...props }, ref) => (
  <ToggleGroupPrimitive.Root ref={ref} className={cn(SEG_GROUP, className)} {...props}>
    {children}
  </ToggleGroupPrimitive.Root>
));

ToggleGroup.displayName = ToggleGroupPrimitive.Root.displayName;

const ToggleGroupItem = React.forwardRef<
  React.ElementRef<typeof ToggleGroupPrimitive.Item>,
  React.ComponentPropsWithoutRef<typeof ToggleGroupPrimitive.Item> & VariantProps<typeof toggleVariants>
>(({ className, children, variant: _variant, size: _size, ...props }, ref) => (
  <ToggleGroupPrimitive.Item
    ref={ref}
    className={cn(SEG_ITEM, SEG_OFF, "data-[state=on]:bg-card data-[state=on]:text-foreground data-[state=on]:shadow-card", className)}
    {...props}
  >
    {children}
  </ToggleGroupPrimitive.Item>
));

ToggleGroupItem.displayName = ToggleGroupPrimitive.Item.displayName;

export { ToggleGroup, ToggleGroupItem };
