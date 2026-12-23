import type { StudioClass } from '../types';

/** The calendar day of a moment in the studio's time zone, such as "2026-03-08". */
export function dayKey(moment: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, dateStyle: 'short' }).format(moment);
}

export function groupByDay(classes: StudioClass[], timeZone: string): Map<string, StudioClass[]> {
  return Map.groupBy(classes, (cls) => dayKey(new Date(cls.startsAt), timeZone));
}

export function weekDays(from: Date, timeZone: string) {
  return Array.from({ length: 7 }, (_, offset) => {
    const day = new Date(from.getTime() + offset * 86_400_000);
    return {
      key: dayKey(day, timeZone),
      label: new Intl.DateTimeFormat('en', { timeZone, weekday: 'long', day: 'numeric' }).format(day),
    };
  });
}
