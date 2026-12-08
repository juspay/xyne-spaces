import { Router } from 'express';
import { DashboardController } from '@/controllers/dashboardController';

// The one untyped browser-facing dashboard route: the AI chat, which streams (SSE). Data sources,
// queries, cancelling a chat, and the dashboards with their participants and tiles are typed routes
// (src/api/dashboards). (The dashboard-ai agent's tool endpoints are typed routes too, in
// src/api/dashboard/claw — machine contract, different auth.)
const ctrl = new DashboardController();

// Mounted at /api/dashboard
export const dashboardRouter = Router().use('/ai', Router().post('/create', ctrl.aiCreate));
