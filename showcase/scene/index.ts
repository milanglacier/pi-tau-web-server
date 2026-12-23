import type { Project } from '../scene.ts';
import { blog } from './blog.ts';
import { bookingsApi } from './bookings-api.ts';
import { churnReport } from './churn-report.ts';
import { homelab } from './homelab.ts';
import { platformInfra } from './platform-infra.ts';
import { sensorIngest } from './sensor-ingest.ts';
import { studioWeb } from './studio-web.ts';
import { trailLog } from './trail-log.ts';

/** The projects with open sessions come first, in the order of their tabs. */
export const PROJECTS: Project[] = [
  studioWeb, bookingsApi, platformInfra, churnReport, sensorIngest, homelab, trailLog, blog,
];
