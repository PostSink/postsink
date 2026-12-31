// What the settings pages are built from: shadcn's Card, Field and Table, as they come.

import { cloneElement, useId, type ComponentProps, type ReactElement, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldTitle } from "@/components/ui/field";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableHead, TableHeader, TableRow } from "@/components/ui/table";

/** A card of rows. */
export function Panel({ children, ...rest }: { children: ReactNode; "data-tour"?: string }) {
  return <Card {...rest}><CardContent><FieldGroup>{children}</FieldGroup></CardContent></Card>;
}

/** What it is about, then what can be done about it. `responsive` is for a row with a text box: it goes under the text when narrow. */
export function Row(props: Omit<ComponentProps<typeof Field>, "className">) {
  return <Field orientation="horizontal" {...props} />;
}

export function Title({ children }: { children: ReactNode }) {
  return <FieldTitle>{children}</FieldTitle>;
}

/** A name and what there is to say about it. */
export function About({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return <FieldContent><FieldTitle>{title}</FieldTitle>{children && <FieldDescription>{children}</FieldDescription>}</FieldContent>;
}

/** A label over a control. `group`: it holds more than one, so the label names the group. */
export function Labelled({ label, help, error, group, children, ...rest }: { label: ReactNode; help?: ReactNode; error?: string; group?: boolean; children: ReactNode; "data-tour"?: string }) {
  const id = useId();
  return (
    <Field data-invalid={!!error || undefined} {...(group ? { "aria-labelledby": `${id}-label` } : {})} {...rest}>
      {group ? <FieldTitle id={`${id}-label`}>{label}</FieldTitle> : <FieldLabel htmlFor={id}>{label}</FieldLabel>}
      {group ? children : cloneElement(children as ReactElement<{ id?: string }>, { id })}
      {error ? <FieldError>{error}</FieldError> : help && <FieldDescription>{help}</FieldDescription>}
    </Field>
  );
}

export function SwitchField({ title, text, checked, onChange, disabled }: { title: ReactNode; text?: ReactNode; checked: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  const id = useId();
  return (
    <Field orientation="horizontal">
      <FieldContent><FieldLabel htmlFor={id}>{title}</FieldLabel>{text && <FieldDescription>{text}</FieldDescription>}</FieldContent>
      <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </Field>
  );
}

export function CheckField({ title, text, checked, onChange, disabled }: { title: ReactNode; text?: ReactNode; checked: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  const id = useId();
  return (
    <Field orientation="horizontal" data-disabled={disabled || undefined}>
      <Checkbox id={id} checked={checked} disabled={disabled} onCheckedChange={(v) => onChange(v === true)} />
      <FieldContent><FieldLabel htmlFor={id}>{title}</FieldLabel>{text && <FieldDescription>{text}</FieldDescription>}</FieldContent>
    </Field>
  );
}

/** One choice of a few, as shadcn's choice cards. */
export function Choices<T extends string>({ value, onChange, options, label, ...rest }: { value: T | ""; onChange: (value: T) => void; options: { value: T; title: ReactNode; text?: ReactNode; disabled?: boolean }[]; label: string; "data-tour"?: string }) {
  const id = useId();
  return (
    <RadioGroup value={value} onValueChange={(v) => onChange(v as T)} aria-label={label} {...rest}>
      {options.map((o) => (
        <FieldLabel key={o.value} htmlFor={`${id}-${o.value}`}>
          <Field orientation="horizontal" data-disabled={o.disabled || undefined}>
            <FieldContent><FieldTitle>{o.title}</FieldTitle>{o.text && <FieldDescription>{o.text}</FieldDescription>}</FieldContent>
            <RadioGroupItem id={`${id}-${o.value}`} value={o.value} disabled={o.disabled} />
          </Field>
        </FieldLabel>
      ))}
    </RadioGroup>
  );
}

/** A mail provider's head: whether it is connected, and what can be done. */
export function ConnectorHead({ name, connected, status, children }: { name: string; connected: boolean; status: ReactNode; children?: ReactNode }) {
  return (
    <Row>
      <FieldContent><FieldTitle>{name}</FieldTitle><FieldDescription role="status"><Badge variant={connected ? "secondary" : "outline"}>{status}</Badge></FieldDescription></FieldContent>
      {children && <div className="flex flex-wrap gap-2">{children}</div>}
    </Row>
  );
}

export function PanelTable({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <Table>
      <TableHeader><TableRow>{head.map((name) => <TableHead key={name}>{name}</TableHead>)}</TableRow></TableHeader>
      <TableBody>{children}</TableBody>
    </Table>
  );
}
