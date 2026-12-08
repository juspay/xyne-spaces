import { Router } from 'express';

const router = Router();

// Typed routes: src/api (the router tree), contracts in @xyne/shared (packages/shared/src/api).
// channelHistory, conversationReplies and conversationAttachments are typed too
// (api.apps.chat): their contracts open the stored messages' sealed text.

export default router;
