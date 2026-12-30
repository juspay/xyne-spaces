import { sdkApi } from '@xyne/spec';
import { implement } from '@/framework/api';
import { sdkChannelsDeskTickets, sdkClawApi, sdkEncryptionRules, sdkMe, sdkMutate, sdkQuery } from './sdk.controller';

/** The SDK API's own routes file: the controller of every `sdkApi` route (direct.ts mountSdkRoutes mounts it). */
export const sdkRoutes = implement(sdkApi, {
  query: sdkQuery,
  mutate: sdkMutate,
  encryptionRules: sdkEncryptionRules,
  me: sdkMe,
  channelsDesk: { tickets: sdkChannelsDeskTickets },
  // DISABLED: Claw (and radar and connectors, which Claw powers) comes in SDK 0.5.0. Re-enable with
  // their contracts (packages/spec/src/contract/sdk-api) and controllers (sdk.controller.ts).
  // claw: { agents: sdkClawAgents, run: sdkClawRun },
  // connectors: { list: sdkConnectors, tools: sdkConnectorTools, call: sdkConnectorCall, connect: sdkConnectorConnect },
  // radar: {
  //   pendingMe: sdkRadarPendingMe,
  //   waitingOn: sdkRadarWaitingOn,
  //   pendingOthers: sdkRadarPendingOthers,
  //   resolve: sdkRadarResolve,
  //   dismiss: sdkRadarDismiss,
  //   rules: sdkRadarRules,
  //   createRule: sdkRadarCreateRule,
  //   updateRule: sdkRadarUpdateRule,
  //   deleteRule: sdkRadarDeleteRule,
  // },
  clawApi: sdkClawApi,
});
