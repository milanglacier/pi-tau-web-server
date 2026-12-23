import Fastify from 'fastify';

import { bookingRoutes } from './routes/bookings.js';
import { classRoutes } from './routes/classes.js';

const app = Fastify({ logger: true });
await app.register(bookingRoutes, { prefix: '/v1' });
await app.register(classRoutes, { prefix: '/v1' });
await app.listen({ host: '0.0.0.0', port: Number(process.env.PORT ?? 8080) });
