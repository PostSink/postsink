import { useState } from "react";
import { RiCloseLine } from "@remixicon/react";
import { Badge } from "@/components/ui/badge";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

/** Chip list editor: type a value and press Enter / comma to add it. */
export function TagInput({
  value, onChange, placeholder, validate, id, max = 100, onDraft,
}: {
  value: string[]; onChange: (v: string[]) => void; placeholder?: string; id?: string; max?: number;
  validate?: (v: string) => string | null;
  /** What is typed and not yet added, for a form that must not save over it. */
  onDraft?: (text: string) => void;
}) {
  const [draft, setText] = useState("");
  const setDraft = (text: string) => { setText(text); onDraft?.(text); };
  const [error, setError] = useState<string | null>(null);

  const commit = (raw: string) => {
    const parts = raw.split(/[\n,]/).map((s) => s.trim()).filter(Boolean);
    if (!parts.length) return;
    const next = [...value];
    for (const p of parts) {
      const msg = validate?.(p) ?? null;
      if (msg) { setError(msg); return; }
      if (!next.includes(p) && next.length < max) next.push(p);
    }
    setError(null);
    onChange(next);
    setDraft("");
  };

  return (
    <div className="flex flex-col gap-2">
      {value.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {value.map((v) => (
            <Badge key={v} variant="secondary">
              {v}
              <button type="button" aria-label={`Remove ${v}`} onClick={() => onChange(value.filter((x) => x !== v))}><RiCloseLine className="size-3" /></button>
            </Badge>
          ))}
        </div>
      )}
      <Input
        id={id} value={draft} placeholder={placeholder} aria-invalid={!!error}
        onChange={(e) => { setDraft(e.target.value); if (error) setError(null); }}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === ",") { e.preventDefault(); commit(draft); } else if (e.key === "Backspace" && !draft && value.length) onChange(value.slice(0, -1)); }}
        onBlur={() => draft && commit(draft)}
        onPaste={(e) => { const t = e.clipboardData.getData("text"); if (/[\n,]/.test(t)) { e.preventDefault(); commit(t); } }}
      />
      {error ? <FieldError>{error}</FieldError> : null}
    </div>
  );
}
