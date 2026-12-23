import type { StudioClass } from '../types';

type Props = { cls: StudioClass; timeZone: string };

export function ClassCard({ cls, timeZone }: Props) {
  const free = cls.capacity - cls.booked;
  const time = new Intl.DateTimeFormat('en', { timeZone, timeStyle: 'short' }).format(new Date(cls.startsAt));
  return (
    <article className="class-card" data-full={free === 0}>
      <time dateTime={cls.startsAt}>{time}</time>
      <h3>{cls.title}</h3>
      <p>{free === 0 ? 'Join the waitlist' : `${free} spots left`}</p>
    </article>
  );
}
