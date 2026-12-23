import { useQuery } from '@tanstack/react-query';

export function useStudio() {
  const { data } = useQuery({ queryKey: ['studio'], queryFn: () => fetch('/v1/studio').then((r) => r.json()) });
  return data ?? { id: '', timeZone: 'UTC' };
}
