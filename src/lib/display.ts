// Shared terminal rendering for the recall CLI.
// ANSI only when stdout is a TTY and NO_COLOR is unset, so piped output and
// tests that capture console.log stay plain text.

const tty = !!process.stdout.isTTY && process.env.NO_COLOR === undefined;

const paint = (open: number, close: number) => (text: string) =>
  tty ? `\u001b[${open}m${text}\u001b[${close}m` : text;

export const dim = paint(2, 22);
export const bold = paint(1, 22);
export const accent = paint(36, 39);
export const warn = paint(33, 39);
export const bad = paint(31, 39);

export const isTTY = tty;

const RULE = '─';

export function rule(width = 44): string {
  return dim(RULE.repeat(width));
}

export function heading(title: string): string {
  return `${bold(accent(title))}\n${rule(Math.max(title.length, 24))}`;
}

export function kv(label: string, value: string, width = 12): string {
  return `${dim(label.padEnd(width))} ${value}`;
}

export function count(label: string, value: number, note = ''): string {
  const n = value.toLocaleString().padStart(8);
  return `  ${label.padEnd(14)} ${bold(n)}${note ? `  ${dim(note)}` : ''}`;
}

export function oneLine(text: string | null | undefined, max: number): string {
  const flat = (text ?? '').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export function shortDate(iso: string | null | undefined): string {
  if (!iso) return dim('—');
  return iso.slice(0, 10);
}

export function tag(text: string): string {
  return dim(`[${text}]`);
}

export function blank(): void {
  console.log('');
}

export function print(text = ''): void {
  console.log(text);
}
