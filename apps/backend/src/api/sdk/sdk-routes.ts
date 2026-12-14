import { sdkApi } from '@xyne/spec';
import { implement } from '@/framework/api';
import {
  sdkChannelsDeskTickets,
  sdkClawApi,
  sdkEncryptionRules,
  sdkMutate,
  sdkQuery,
  sdkClawAgents,
  sdkClawRun,
  sdkConnectorCall,
  sdkConnectorConnect,
  sdkConnectorTools,
  sdkConnectors,
  sdkMe,
  sdkRadarCreateRule,
  sdkRadarDeleteRule,
  sdkRadarDismiss,
  sdkRadarPendingMe,
  sdkRadarPendingOthers,
  sdkRadarResolve,
  sdkRadarRules,
  sdkRadarUpdateRule,
  sdkRadarWaitingOn,
} from './sdk.controller';

/** The SDK API's own routes file: the controller of every `sdkApi` route (mountSdkApi registers it). */
export const sdkRoutes = implement(sdkApi, {
  query: sdkQuery,
  mutate: sdkMutate,
  encryptionRules: sdkEncryptionRules,
  me: sdkMe,
  channelsDesk: { tickets: sdkChannelsDeskTickets },
  claw: { agents: sdkClawAgents, run: sdkClawRun },
  connectors: { list: sdkConnectors, tools: sdkConnectorTools, call: sdkConnectorCall, connect: sdkConnectorConnect },
  radar: {
    pendingMe: sdkRadarPendingMe,
    waitingOn: sdkRadarWaitingOn,
    pendingOthers: sdkRadarPendingOthers,
    resolve: sdkRadarResolve,
    dismiss: sdkRadarDismiss,
    rules: sdkRadarRules,
    createRule: sdkRadarCreateRule,
    updateRule: sdkRadarUpdateRule,
    deleteRule: sdkRadarDeleteRule,
  },
  clawApi: sdkClawApi,
});
