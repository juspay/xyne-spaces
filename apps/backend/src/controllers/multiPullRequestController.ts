// Disabled (unused route). To bring it back, uncomment it here, in api/routes.ts, api/controllers.ts and the contract.
// import { api } from '@xyne/spec';
// import { ContractError, controller } from '@/framework/api';
// import { MultiPullRequestService } from '../services/multiPullRequestService.js';
// import { MultiBitbucketConfig, RepositoryConfig } from '../types/bitbucket.js';
// import {logger} from '@/utils/logger';
// import { config } from '@/config/env';
//
// export class MultiPullRequestController {
//   private multiPullRequestService: MultiPullRequestService;
//
//   constructor() {
//     // Define all repositories
//     const repositories: RepositoryConfig[] = [
//       { repositorySlug: 'euler-api-gateway', projectKey: 'EXC', displayName: 'Euler API Gateway' },
//       { repositorySlug: 'euler-api-txns', projectKey: 'JBIZ', displayName: 'Euler API Transactions' },
//       { repositorySlug: 'ardra-b2b', projectKey: 'JBIZ', displayName: 'Ardra B2B' },
//       { repositorySlug: 'euler-lsp-api-gateway', projectKey: 'CREDIT', displayName: 'Euler LSP API Gateway' },
//       { repositorySlug: 'euler-lsp', projectKey: 'CREDIT', displayName: 'Euler LSP' },
//       { repositorySlug: 'newton-hs', projectKey: 'AX', displayName: 'Newton HS' },
//       { repositorySlug: 'euler-api-pre-txn', projectKey: 'JBIZ', displayName: 'Euler API Pre Transaction' },
//       { repositorySlug: 'offer-engine', projectKey: 'JBIZ', displayName: 'Offer Engine' },
//       { repositorySlug: 'euler-api-order', projectKey: 'JBIZ', displayName: 'Euler API Order' },
//       { repositorySlug: 'morpheus-hs', projectKey: 'DREAM', displayName: 'Morpheus HS' },
//       { repositorySlug: 'pragati', projectKey: 'REC', displayName: 'Pragati' },
//       { repositorySlug: 'euler-api-dashboard', projectKey: 'JBIZ', displayName: 'Euler API Dashboard' },
//       { repositorySlug: 'euler-api-card', projectKey: 'JBIZ', displayName: 'Euler API Card' },
//       { repositorySlug: 'euler-api-customer', projectKey: 'JBIZ', displayName: 'Euler API Customer' },
//       { repositorySlug: 'euler-api-token', projectKey: 'JBIZ', displayName: 'Euler API Token' }
//     ];
//
//     // Initialize with configuration from environment variables
//     const bitbucketConfig: MultiBitbucketConfig = {
//       baseUrl: config.bitbucket.baseUrl,
//       repositories: repositories,
//       username: config.bitbucket.apiUsername,
//       password: config.bitbucket.password,
//       token: config.bitbucket.token
//     };
//
//     this.multiPullRequestService = new MultiPullRequestService(bitbucketConfig);
//   }
//
//
//   /**
//    * Get pull requests from all repositories
//    * GET /api/analytics/multi-pull-requests?days=3
//    * Typed (api.analytics.multiPullRequests): the analytics group's checks (workspace, route ACL,
//    * ANALYTICS admin) have run.
//    */
//   getAllPullRequests = controller(api.analytics.multiPullRequests, async ({ query, user }) => {
//     const days = parseInt(query.days as string) || 3;
//
//     if (days < 1 || days > 30) {
//       throw new ContractError(400, {
//         success: false,
//         error: 'Days parameter must be between 1 and 30',
//         timestamp: new Date().toISOString()
//       });
//     }
//
//     // Bitbucket's answers are read under the workspace's keys through the egress gateway.
//     const workspaceId = user?.workspaceId;
//     if (!workspaceId) {
//       throw new ContractError(401, { success: false, error: 'User not authenticated', timestamp: new Date().toISOString() });
//     }
//
//     try {
//       const pullRequests = await this.multiPullRequestService.getAllPullRequestsFromLastDays(workspaceId, days);
//
//       return {
//         success: true as const,
//         data: pullRequests,
//         metadata: {
//           count: pullRequests.length,
//           days: days,
//           repositories: [...new Set(pullRequests.map(pr => `${pr.projectKey}/${pr.repositorySlug}`))],
//           dateRange: {
//             from: new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString(),
//             to: new Date().toISOString()
//           }
//         },
//         timestamp: new Date().toISOString()
//       };
//     } catch (error) {
//       logger.error('Error fetching all pull requests:', error);
//       throw new ContractError(500, {
//         success: false,
//         error: 'Failed to fetch pull requests from all repositories',
//         details: error instanceof Error ? error.message : 'Unknown error',
//         timestamp: new Date().toISOString()
//       });
//     }
//   });
// }
//
// export const multiPullRequestController = new MultiPullRequestController();
