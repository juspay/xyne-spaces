import express from 'express';
import { customEmojiController } from '../controllers/customEmojiController';
import { uploadSingle } from '../middleware/upload';
// Typed routes: src/api (the router tree), contracts in @xyne/shared (packages/shared/src/api).


const router = express.Router();

// Typed routes (api.emojis: list, stream, get, delete) are served by the API router behind the contract gate.
// The upload stays here: the SDK dispatcher (api/sdk/direct.ts) still calls createCustomEmoji
// as an Express handler.
// Create emoji with file upload - upload middleware must come before auth
// Note: auth is applied at app.ts level
router.post('/', uploadSingle({ maxBytes: 256 * 1024 }), customEmojiController.createCustomEmoji);

export default router;
