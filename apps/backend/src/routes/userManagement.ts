import { Router } from 'express';

const router = Router();

// Note: Authentication and ACL middleware are applied at the app level
// These routes are protected and only accessible to admin users
// Basic user operations (list, search, get by ID) are now in /api/users without ACL
// Every user-management route is now a typed route (api.userManagement, src/api/routes.ts),
// answered before this router.

export default router;
