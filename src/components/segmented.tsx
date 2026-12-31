import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

/** One choice of a few, side by side. */
export function Segmented<T extends string>({ value, onChange, options, label }: { value: T; onChange: (value: T) => void; options: readonly (readonly [T, string])[]; label: string }) {
  return (
    <ToggleGroup type="single" variant="outline" value={value} onValueChange={(v) => v && onChange(v as T)} aria-label={label}>
      {options.map(([v, text]) => <ToggleGroupItem key={v} value={v}>{text}</ToggleGroupItem>)}
    </ToggleGroup>
  );
}
