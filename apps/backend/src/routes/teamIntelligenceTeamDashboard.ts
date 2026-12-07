import { trackHttpHandler } from '@/utils/httpWork';
import { Router } from 'express';
import { teamIntelligenceTeamController } from '@/controllers/teamIntelligenceTeamController';

const router = Router();

// GET /api/team-intelligence-dashboard/team/bullets?from=YYYY-MM-DD&to=YYYY-MM-DD&teamId=team-123
router.get('/bullets', trackHttpHandler(teamIntelligenceTeamController.getTeamBullets));

// GET /api/team-intelligence-dashboard/team/leadership-snapshots?from=YYYY-MM-DD&to=YYYY-MM-DD&teamId=team-123
router.get('/leadership-snapshots', trackHttpHandler(teamIntelligenceTeamController.getTeamLeadershipSnapshots));
router.get(
  '/leadership-sections/:section',
  trackHttpHandler(teamIntelligenceTeamController.getTeamLeadershipSection)
);

// GET /api/team-intelligence-dashboard/team/pr?from=YYYY-MM-DD&to=YYYY-MM-DD&prId=3110
router.get('/pr', trackHttpHandler(teamIntelligenceTeamController.getPrByDate));

// GET /api/team-intelligence-dashboard/team/usage?from=YYYY-MM-DD&to=YYYY-MM-DD&teamId=team-123
router.get('/usage', trackHttpHandler(teamIntelligenceTeamController.getTeamUsageSummary));

// GET /api/team-intelligence-dashboard/team/channel-recaps?from=YYYY-MM-DD&to=YYYY-MM-DD&page=1&limit=10 (provide `teamId` as a query parameter)
router.get('/channel-recaps', trackHttpHandler(teamIntelligenceTeamController.getTeamChannelRecaps));
// GET /api/team-intelligence-dashboard/team/channel-tickets?from=YYYY-MM-DD&to=YYYY-MM-DD&page=1&limit=10 (provide `teamId` as a query parameter)
router.get('/channel-tickets', trackHttpHandler(teamIntelligenceTeamController.getTeamChannelTickets));

export default router;
