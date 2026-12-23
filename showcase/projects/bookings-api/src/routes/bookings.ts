import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import { cancelBooking, createBooking } from '../services/bookings.js';

const NewBooking = z.object({ classId: z.uuid(), memberId: z.uuid() });

export const bookingRoutes: FastifyPluginAsync = async (app) => {
  app.post('/bookings', async (request, reply) => {
    const { classId, memberId } = NewBooking.parse(request.body);
    const booking = await createBooking(classId, memberId);
    return reply.code(201).send(booking);
  });

  app.delete<{ Params: { id: string } }>('/bookings/:id', async (request, reply) => {
    await cancelBooking(request.params.id);
    return reply.code(204).send();
  });
};
