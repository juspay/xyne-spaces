// DISABLED: route removed (/api/ai); kept for reference. Re-enable by uncommenting.
export {};
// /**
//  * Controller for AI-powered features
//  */
//
// import type { Request, Response } from 'express';
// import { generateTitle } from '../services/agents/title-generator.js';
// import type {
//   TitleGeneratorInput,
//   TitleGeneratorContext,
// } from '../services/agents/title-generator.js';
// import { rewriteEmailText } from '../agents/email-quick-rewrite/index.js';
// import type {
//   EmailQuickRewriteInput,
//   EmailQuickRewriteContext,
// } from '../agents/email-quick-rewrite/index.js';
//
// /**
//  * Generate a title from a description
//  */
// export async function generateTitleFromDescription(req: Request, res: Response): Promise<void> {
//   try {
//     const { description, maxLength } = req.body;
//     const userId = req.user?.id;
//
//     if (!description || typeof description !== 'string') {
//       res.status(400).json({
//         error: 'Description is required and must be a string',
//       });
//       return;
//     }
//
//     if (description.trim().length < 5) {
//       res.status(400).json({
//         error: 'Description must be at least 5 characters',
//       });
//       return;
//     }
//
//     const input: TitleGeneratorInput = {
//       description: description.trim(),
//       maxLength: maxLength || 100,
//     };
//
//     const context: TitleGeneratorContext = {
//       userId,
//     };
//
//     const result = await generateTitle(input, context);
//
//     res.json({
//       title: result.title,
//       ticketType: result.ticketType,
//     });
//   } catch (_) {
//     res.status(500).json({
//       error: 'Failed to generate title',
//       message: 'An unexpected error occurred. Please try again later.',
//     });
//   }
// }
//
// /**
//  * Rewrite email text based on the provided query/prompt
//  */
// export async function rewriteEmail(req: Request, res: Response): Promise<void> {
//   try {
//     const { query } = req.body;
//     const userId = req.user?.id;
//
//     if (!query || typeof query !== 'string') {
//       res.status(400).json({
//         error: 'query is required and must be a string',
//       });
//       return;
//     }
//
//     if (query.trim().length === 0) {
//       res.status(400).json({
//         error: 'query cannot be empty',
//       });
//       return;
//     }
//
//     const input: EmailQuickRewriteInput = {
//       query: query.trim(),
//     };
//
//     const context: EmailQuickRewriteContext = {
//       userId,
//     };
//
//     const result = await rewriteEmailText(input, context);
//
//     res.json({
//       rewrittenText: result.rewrittenText,
//     });
//   } catch (_) {
//     res.status(500).json({
//       error: 'Failed to rewrite email',
//       message: 'An unexpected error occurred. Please try again later.',
//     });
//   }
// }
