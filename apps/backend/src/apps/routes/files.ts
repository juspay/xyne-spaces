import { trackHttpHandler } from '@/utils/httpWork';
import { Router } from 'express';
import { FilesController } from '../controllers/filesController';
import { validateChannelAccessForPost } from '../middelware/channelValidation';
import { requirePermission } from '@/middleware/requirePermission';
// Typed routes: src/api (the router tree), contracts in @xyne/shared (packages/shared/src/api).


const router = Router();
const filesController = new FilesController();

router.post('/filesUpload', requirePermission('files:write'), trackHttpHandler(validateChannelAccessForPost), trackHttpHandler(filesController.uploadFiles));
router.get('/download/:attachmentId', requirePermission('files:read'), trackHttpHandler(filesController.downloadFile));

export default router;
