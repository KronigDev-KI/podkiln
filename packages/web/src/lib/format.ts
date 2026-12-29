import type { Lang, Messages } from '../i18n/index.tsx';

export const DASH = '–';

export function formatter(lang: Lang) {
  const num = (value: number | null | undefined, digits = 0) =>
    value === null || value === undefined || !Number.isFinite(value)
      ? DASH
      : new Intl.NumberFormat(lang, { maximumFractionDigits: digits }).format(value);
  return {
    num,
    gb(mb: number | null | undefined) {
      if (mb === null || mb === undefined) return DASH;
      if (mb > 0 && mb < 1024) return `${num(mb)} MB`;
      return `${num(mb / 1024, mb < 10_240 ? 1 : 0)} GB`;
    },
    bytes(n: number | null | undefined): string {
      if (n === null || n === undefined) return DASH;
      if (n < 1024 ** 2) return `${num(Math.ceil(n / 1024))} KB`;
      if (n >= 1024 ** 4) return `${num(n / 1024 ** 4, 1)} TB`;
      return this.gb(n / 1024 ** 2);
    },
    time: (at: string | number | Date) =>
      new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit' }).format(new Date(at)),
    dateTime: (at: string | number | Date) =>
      new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(at)),
    day: (at: string | number | Date) => new Intl.DateTimeFormat(lang, { dateStyle: 'full' }).format(new Date(at)),
  };
}

export function duration(seconds: number, { units: u }: Pick<Messages, 'units'>): string {
  const min = Math.floor(seconds / 60);
  if (min < 1) return `< 1 ${u.min}`;
  const parts: [number, string][] = [
    [Math.floor(min / 1440), u.d],
    [Math.floor(min / 60) % 24, u.h],
    [min % 60, u.min],
  ];
  const first = parts.findIndex(([n]) => n > 0);
  return parts
    .slice(first, first + 2)
    .filter(([n]) => n > 0)
    .map(([n, unit]) => `${n} ${unit}`)
    .join(' ');
}
