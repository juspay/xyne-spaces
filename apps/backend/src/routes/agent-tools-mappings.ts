import { trackHttpHandler } from '@/utils/httpWork';
import { Router } from 'express';
import { AgentToolsMappingController } from '../controllers/agentToolsMappingController';

const router = Router();
const mappingController = new AgentToolsMappingController();

// Create a new agent-tool mapping
router.post('/', trackHttpHandler(mappingController.createMapping));

// Get all mappings with pagination and filtering
router.get('/', trackHttpHandler(mappingController.getAllMappings));

// Get comprehensive mapping of all agents to all tools
router.get('/all-agents-tools-mapping', trackHttpHandler(mappingController.getAllAgentsToolsMapping));

// Get enabled mappings
router.get('/enabled', trackHttpHandler(mappingController.getEnabledMappings));

// Bulk create/update mappings
router.post('/bulk-create', trackHttpHandler(mappingController.bulkCreateMappings));

// Get mappings by status
router.get('/status/:status', trackHttpHandler(mappingController.getMappingsByStatus));

// Get mappings by agent ID
router.get('/agent/:agentId', trackHttpHandler(mappingController.getMappingsByAgentId));

// Get mappings by tool ID
router.get('/tool/:toolId', trackHttpHandler(mappingController.getMappingsByToolId));

// Get mapping by agent and tool
router.get('/agent/:agentId/tool/:toolId', trackHttpHandler(mappingController.getMappingByAgentAndTool));

// Get mappings with details for an agent
router.get('/agent/:agentId/details', trackHttpHandler(mappingController.getMappingsWithDetails));

// Enable tool for agent
router.post('/agent/:agentId/tool/:toolId/enable', trackHttpHandler(mappingController.enableToolForAgent));

// Disable tool for agent
router.post('/agent/:agentId/tool/:toolId/disable', trackHttpHandler(mappingController.disableToolForAgent));

// Map all tools to a specific agent
router.post('/agent/:agentId/map-all-tools', trackHttpHandler(mappingController.mapAllToolsToAgent));

// Map a specific tool to all agents
router.post('/tool/:toolId/map-to-all-agents', trackHttpHandler(mappingController.mapToolToAllAgents));

// Get mapping by ID
router.get('/:id', trackHttpHandler(mappingController.getMappingById));

// Update mapping by ID
router.put('/:id', trackHttpHandler(mappingController.updateMapping));

export default router;
