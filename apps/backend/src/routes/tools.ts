import { trackHttpHandler } from '@/utils/httpWork';
import { Router } from 'express';
import { ToolController } from '../controllers/toolController';

const router = Router();
const toolController = new ToolController();

// Create a new tool
router.post('/', trackHttpHandler(toolController.createTool));

// Get all tools with pagination and filtering
router.get('/', trackHttpHandler(toolController.getAllTools));

// Get tool by ID (supports includeAgents query parameter)
router.get('/:id', trackHttpHandler(toolController.getToolById));

// Get tool by name
router.get('/name/:name', trackHttpHandler(toolController.getToolByName));

// Update tool by ID
router.put('/:id', trackHttpHandler(toolController.updateTool));

// Get tools by status
router.get('/status/:status', trackHttpHandler(toolController.getToolsByStatus));

// Get enabled tools
router.get('/enabled', trackHttpHandler(toolController.getEnabledTools));

export default router;
