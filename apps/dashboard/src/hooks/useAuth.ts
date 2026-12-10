import { useSelector } from '@xstate/react';
import { useCallback } from 'react';
import axios from 'axios';
import { authActor } from '../machines/authMachine';
import type {
  AuthState,
  User,
  Workspace,
  OAuthCallbackOutput,
  EnterpriseJoinTarget,
} from '../machines/authMachine';
import { Context } from '@xyne/shared/index';
import { apiInstance } from '../services/clients/apiClient';
import {
  AUTH_ERROR_FALLBACK,
  AUTH_NETWORK_ERROR,
  AUTH_SERVER_ERROR,
  getAuthErrorMessage,
} from '../utils/authErrorCopy';

type AuthErrorBody = { error?: string; message?: string; existingProvider?: string };

export interface UseAuthReturn {
  // State
  user: User | null;
  error: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  state: AuthState;
  isNewUser: boolean;
  workspaces: Workspace[];
  pendingUserData: { email: string; name: string; picture?: string } | null;
  isSelectingWorkspace: boolean;
  isCreatingOrg: boolean;
  isSubmittingCreateOrg: boolean;
  isLoggingInToWorkspace: boolean;
  userExistsButRemoved: boolean;
  selfDmChannelId: string | null;
  landingChannelId: string | null;
  enterpriseJoinTarget: EnterpriseJoinTarget | null;

  signInWithGoogle: () => void;
  signInWithMicrosoft: () => void;
  signInWithEmail: (email: string, password: string, invitationId?: string) => Promise<void>;
  logout: () => void;
  clearError: () => void;
  selectWorkspace: (workspaceId: string) => void;
  createOrg: (orgName: string, workspaceName: string) => void;
}

export const useAuth = (): UseAuthReturn => {
  const state = useSelector(authActor, state => state);
  const send = useCallback((event: Parameters<typeof authActor.send>[0]) => {
    authActor.send(event);
  }, []);

  const logout = useCallback(() => {
    send({ type: 'LOGOUT' });
  }, [send]);

  const signInWithGoogle = useCallback(() => {
    send({ type: 'GOOGLE_SIGNIN' });
  }, [send]);

  const signInWithMicrosoft = useCallback(() => {
    send({ type: 'MICROSOFT_SIGNIN' });
  }, [send]);

  const signInWithEmail = useCallback(
    async (email: string, password: string, invitationId?: string) => {
      send({ type: 'EMAIL_SIGNIN' });
      try {
        const response = await apiInstance.post(
          '/v2/auth/email/login',
          { email, password, invitationId },
          { timeout: 15000 },
        );
        const data = response.data as {
          success: boolean;
          user?: User;
          workspaces: Workspace[];
          pendingUserData: { email: string; name: string; picture?: string };
          userExistsButRemoved: boolean;
          autoLoginWorkspace?: string;
          invitationPending?: boolean;
          invitationId?: string;
        };

        if (!data.success) {
          send({ type: 'AUTH_ERROR', message: AUTH_ERROR_FALLBACK });
          return;
        }

        // If this is an invited user who hasn't accepted yet, redirect to the
        // invitation page
        if (data.invitationPending && data.invitationId) {
          window.location.replace(
            `/invite?invitationId=${encodeURIComponent(data.invitationId)}` +
              `&loginComplete=true` +
              `&loggedInEmail=${encodeURIComponent(data.pendingUserData.email)}`,
          );
          return;
        }

        authActor.send({
          type: 'OAUTH_CALLBACK_COMPLETE',
          output: {
            ...(data.user ? { user: data.user } : {}),
            workspaces: data.workspaces,
            pendingUserData: data.pendingUserData,
            userExistsButRemoved: data.userExistsButRemoved,
            autoLoginWorkspace: data.autoLoginWorkspace,
          } as OAuthCallbackOutput,
        });
      } catch (err) {
        const body =
          (err as { responseData?: AuthErrorBody })?.responseData ??
          (axios.isAxiosError(err) ? (err.response?.data as AuthErrorBody | undefined) : undefined);
        const status =
          (err as { status?: number })?.status ??
          (axios.isAxiosError(err) ? err.response?.status : undefined);
        const statusError =
          status === undefined ? AUTH_NETWORK_ERROR : status >= 500 ? AUTH_SERVER_ERROR : undefined;

        send({
          type: 'AUTH_ERROR',
          message:
            getAuthErrorMessage(body?.error, { existingProvider: body?.existingProvider }) ??
            statusError ??
            body?.message ??
            AUTH_ERROR_FALLBACK,
        });
      }
    },
    [send],
  );

  const clearError = useCallback(() => {
    send({ type: 'CLEAR_ERROR' });
  }, [send]);

  const selectWorkspace = useCallback(
    (workspaceId: string) => {
      send({ type: 'SELECT_WORKSPACE', workspaceId });
    },
    [send],
  );

  const createOrg = useCallback(
    (orgName: string, workspaceName: string) => {
      send({ type: 'SUBMIT_CREATE_ORG', orgName, workspaceName });
    },
    [send],
  );

  return {
    // State
    user: state.context.user,
    error: state.context.error,
    isAuthenticated: state.matches('authenticated'),
    isLoading:
      state.matches('checkingSession') ||
      state.matches('processingOAuthCallback') ||
      state.matches('validatingSession') ||
      state.matches('loggingOut') ||
      state.matches('authenticating') ||
      state.matches('loggingInToWorkspace'),
    state: state.value as AuthState,
    isNewUser: state.context.isNewUser,
    workspaces: state.context.workspaces,
    pendingUserData: state.context.pendingUserData,
    isSelectingWorkspace: state.matches('selectingWorkspace'),
    isCreatingOrg: state.matches('creatingOrg') || state.matches('submittingCreateOrg'),
    isSubmittingCreateOrg: state.matches('submittingCreateOrg'),
    isLoggingInToWorkspace: state.matches('loggingInToWorkspace'),
    userExistsButRemoved: state.context.userExistsButRemoved,
    selfDmChannelId: state.context.selfDmChannelId,
    landingChannelId: state.context.landingChannelId,
    enterpriseJoinTarget: state.context.enterpriseJoinTarget,

    signInWithGoogle,
    signInWithMicrosoft,
    signInWithEmail,
    logout,
    clearError,
    selectWorkspace,
    createOrg,
  };
};

export const useAuthContextValues = (): Context => {
  const { user } = useAuth();
  if (!user) {
    throw new Error('User must be logged in to create query context');
  }
  return {
    userID: user.id,
    workspaceId: user.workspaceId,
    role: user.role,
    orgRole: user.orgRole,
    memberId: user.memberId,
  };
};

// Analytics permissions hook - handles permission checking for analytics features
