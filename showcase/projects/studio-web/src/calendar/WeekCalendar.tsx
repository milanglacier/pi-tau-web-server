import { useClasses } from '../hooks/useClasses';
import { ClassCard } from './ClassCard';
import { groupByDay, weekDays } from './days';

type Props = { studioId: string; timeZone: string };

export function WeekCalendar({ studioId, timeZone }: Props) {
  const { data: classes = [], isPending } = useClasses(studioId);
  const byDay = groupByDay(classes, timeZone);

  if (isPending) return <p className="calendar-loading">Loading classes…</p>;
  return (
    <div className="calendar">
      {weekDays(new Date(), timeZone).map((day) => (
        <section key={day.key} aria-label={day.label}>
          <h2>{day.label}</h2>
          {(byDay.get(day.key) ?? []).map((cls) => (
            <ClassCard key={cls.id} cls={cls} timeZone={timeZone} />
          ))}
        </section>
      ))}
    </div>
  );
}
