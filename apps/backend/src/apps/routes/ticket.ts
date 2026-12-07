import { trackHttpHandler } from '@/utils/httpWork';
import { Router } from 'express';
import { TicketController } from '../controllers/ticketController';
import { validateChannelAccessForPost } from '../middelware/channelValidation';
import { requirePermission } from '@/middleware/requirePermission';
import { uploadMultiple } from '@/middleware/upload';

const router = Router();
// Typed routes: src/api (the router tree), contracts in @xyne/shared (packages/shared/src/api).

const ticketController = new TicketController();

router.post('/createTicket', requirePermission('tickets:write'), trackHttpHandler(validateChannelAccessForPost), trackHttpHandler(ticketController.createTicket));
router.post('/createEmailTicket', requirePermission('tickets:write'), trackHttpHandler(validateChannelAccessForPost), trackHttpHandler(ticketController.createEmailTicket));
router.post('/appDeskInbound', requirePermission('desk:write'), trackHttpHandler(uploadMultiple), trackHttpHandler(validateChannelAccessForPost), trackHttpHandler(ticketController.appDeskInbound));
router.post('/updateTicket', requirePermission('tickets:write'), trackHttpHandler(validateChannelAccessForPost), trackHttpHandler(ticketController.updateTicket));
router.post('/updateFormField', requirePermission('tickets:write'), trackHttpHandler(validateChannelAccessForPost), trackHttpHandler(ticketController.updateFormField));
router.post('/disableEmailSend', requirePermission('tickets:write'), trackHttpHandler(validateChannelAccessForPost), trackHttpHandler(ticketController.disableEmailSend));
router.post('/enableEmailSend', requirePermission('tickets:write'), trackHttpHandler(validateChannelAccessForPost), trackHttpHandler(ticketController.enableEmailSend));
router.post('/list/search', requirePermission('tickets:read'), trackHttpHandler(ticketController.searchTickets));
// Must stay above '/:xyneId' so "boards" isn't captured as a xyneId.
router.get('/:ticketId/conversation', requirePermission('tickets:read'), trackHttpHandler(ticketController.getConversation));
router.get('/:xyneId', requirePermission('tickets:read'), trackHttpHandler(ticketController.getInfo));


export default router;
