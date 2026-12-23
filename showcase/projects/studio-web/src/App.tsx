import { WeekCalendar } from './calendar/WeekCalendar';
import { useStudio } from './hooks/useStudio';

export function App() {
  const studio = useStudio();
  return <WeekCalendar studioId={studio.id} timeZone={studio.timeZone} />;
}
