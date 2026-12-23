import { useQuery } from '@tanstack/react-query';

import type { StudioClass } from '../types';

export function useClasses(studioId: string) {
  return useQuery({
    queryKey: ['classes', studioId],
    queryFn: async (): Promise<StudioClass[]> => {
      const response = await fetch(`/v1/classes?studio=${studioId}`);
      if (!response.ok) throw new Error(`Could not load classes (${response.status})`);
      return response.json();
    },
  });
}
