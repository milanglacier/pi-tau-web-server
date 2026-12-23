import type { FastifyPluginAsync } from 'fastify';

import { pool } from '../db/pool.js';

export const classRoutes: FastifyPluginAsync = async (app) => {
  app.get<{ Querystring: { studio: string; from: string; to: string } }>('/classes', async (request) => {
    const { studio, from, to } = request.query;
    const { rows } = await pool.query(
      `SELECT id, title, starts_at, capacity, booked
         FROM classes_with_counts
        WHERE studio_id = $1 AND starts_at >= $2 AND starts_at < $3
        ORDER BY starts_at`,
      [studio, from, to],
    );
    return rows;
  });
};
