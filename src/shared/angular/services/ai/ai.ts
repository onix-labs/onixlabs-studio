import { Service } from '@angular/core';
import { AiChannel, AiClient } from '@shared/api/ai-channels';
import { Bridge } from '@shared/api/bridge';
import type {
  AiAuthStatus,
  AiBridgeReply,
  AiBridgeRequest,
  AiConnection,
  AiConnectionAuthRequest,
  AiDiscoverModelsRequest,
  AiDiscoverModelsResult,
  AiEditDecisionReply,
  AiEvent,
  AiInputReply,
  AiPermissionGrant,
  AiPermissionReply,
  AiProviderInfo,
  AiRemoteControlMode,
  AiRevokePermissionGrant,
  AiSetWorkspaceExclusions,
  AiWorkspaceExclusions,
  AiWorkspacePermissionConsent,
  AiWorkspacePermissions,
  AiRunRequest,
  AiSetConnectionKeyRequest,
  AiSteerRequest,
  AiStopTaskRequest,
  AiSignInProgress,
  AiSignInRequest,
  AiSignInStatus,
} from '@shared/api/ai-types';

/**
 * Builds an {@link AiClient} that forwards each operation to its {@link AiChannel} over the generic
 * transport. Auth/config/run-control map to `invoke`; the event and in-app-capability streams map to
 * `on` (the transport strips the Electron event and hands back an unsubscribe); the replies map to
 * `send`. Kept as a free function so the client is assembled from a non-null bridge.
 * @param bridge The generic transport to forward over.
 * @returns Returns the client bound to the bridge.
 */
function createClient(bridge: Bridge): AiClient {
  return {
    getConnectionAuthStatus: (request: AiConnectionAuthRequest): Promise<AiAuthStatus> =>
      bridge.invoke(AiChannel.ConnectionAuthStatus, request),
    setConnectionKey: (request: AiSetConnectionKeyRequest): Promise<AiAuthStatus> =>
      bridge.invoke(AiChannel.SetConnectionKey, request),
    clearConnectionKey: (request: AiConnectionAuthRequest): Promise<AiAuthStatus> =>
      bridge.invoke(AiChannel.ClearConnectionKey, request),
    listProviders: (connections: readonly AiConnection[]): Promise<readonly AiProviderInfo[]> =>
      bridge.invoke(AiChannel.ListProviders, connections),
    discoverModels: (request: AiDiscoverModelsRequest): Promise<AiDiscoverModelsResult> =>
      bridge.invoke(AiChannel.DiscoverModels, request),
    run: (request: AiRunRequest): Promise<void> => bridge.invoke(AiChannel.Run, request),
    abort: (requestId: string): Promise<void> => bridge.invoke(AiChannel.Abort, requestId),
    steer: (request: AiSteerRequest): Promise<boolean> => bridge.invoke(AiChannel.Steer, request),
    stopTask: (request: AiStopTaskRequest): Promise<void> =>
      bridge.invoke(AiChannel.StopTask, request),
    closeSession: (agentSessionId: string): Promise<void> =>
      bridge.invoke(AiChannel.CloseSession, agentSessionId),
    setSessionRemoteControl: (agentSessionId: string, mode: AiRemoteControlMode): Promise<void> =>
      bridge.invoke(AiChannel.SetSessionRemoteControl, agentSessionId, mode),
    stopAgent: (agentSessionId: string): Promise<void> =>
      bridge.invoke(AiChannel.StopAgent, agentSessionId),
    getRemoteNotifications: (): Promise<boolean> => bridge.invoke(AiChannel.GetRemoteNotifications),
    setRemoteNotifications: (enabled: boolean): Promise<void> =>
      bridge.invoke(AiChannel.SetRemoteNotifications, enabled),
    checkSignIn: (request: AiSignInRequest): Promise<AiSignInStatus> =>
      bridge.invoke(AiChannel.CheckSignIn, request),
    startSignIn: (request: AiSignInRequest): Promise<void> =>
      bridge.invoke(AiChannel.StartSignIn, request),
    cancelSignIn: (): Promise<void> => bridge.invoke(AiChannel.CancelSignIn),
    signOut: (request: AiSignInRequest): Promise<void> => bridge.invoke(AiChannel.SignOut, request),
    onSignInProgress: (listener: (progress: AiSignInProgress) => void): (() => void) =>
      bridge.on(AiChannel.SignInProgress, (...args: unknown[]): void =>
        listener(args[0] as AiSignInProgress),
      ),
    onEvent: (listener: (event: AiEvent) => void): (() => void) =>
      bridge.on(AiChannel.Event, (...args: unknown[]): void => listener(args[0] as AiEvent)),
    onBridgeRequest: (handler: (request: AiBridgeRequest) => void): (() => void) =>
      bridge.on(AiChannel.BridgeRequest, (...args: unknown[]): void =>
        handler(args[0] as AiBridgeRequest),
      ),
    respondBridge: (reply: AiBridgeReply): void => {
      bridge.send(AiChannel.BridgeReply, reply);
    },
    respondPermission: (reply: AiPermissionReply): void => {
      bridge.send(AiChannel.PermissionReply, reply);
    },
    listPermissionGrants: (): Promise<readonly AiPermissionGrant[]> =>
      bridge.invoke(AiChannel.ListPermissionGrants),
    revokePermissionGrant: (request: AiRevokePermissionGrant): Promise<boolean> =>
      bridge.invoke(AiChannel.RevokePermissionGrant, request),
    takeNarrowedGrants: (): Promise<readonly string[]> =>
      bridge.invoke(AiChannel.TakeNarrowedGrants),
    getWorkspaceExclusions: (workspaceRoot: string): Promise<AiWorkspaceExclusions | null> =>
      bridge.invoke(AiChannel.GetWorkspaceExclusions, workspaceRoot),
    setPrivateExclusions: (
      request: AiSetWorkspaceExclusions,
    ): Promise<AiWorkspaceExclusions | null> =>
      bridge.invoke(AiChannel.SetPrivateExclusions, request),
    reviewSharedExclusions: (
      request: AiSetWorkspaceExclusions,
    ): Promise<AiWorkspaceExclusions | null> =>
      bridge.invoke(AiChannel.ReviewSharedExclusions, request),
    getWorkspacePermissions: (workspaceRoot: string): Promise<AiWorkspacePermissions | null> =>
      bridge.invoke(AiChannel.GetWorkspacePermissions, workspaceRoot),
    setWorkspacePermissionConsent: (
      request: AiWorkspacePermissionConsent,
    ): Promise<AiWorkspacePermissions | null> =>
      bridge.invoke(AiChannel.SetWorkspacePermissionConsent, request),
    respondInput: (reply: AiInputReply): void => {
      bridge.send(AiChannel.InputReply, reply);
    },
    respondEditDecision: (reply: AiEditDecisionReply): void => {
      bridge.send(AiChannel.EditDecisionReply, reply);
    },
  };
}

/**
 * Represents the renderer-side client for the AI-agent capability. It wraps the generic {@link Bridge}
 * transport, exposing the typed {@link AiClient} operations under {@link Ai.client}.
 *
 * When the application runs outside Electron (served as a plain web app or under unit tests) the bridge
 * is absent and {@link Ai.client} is undefined, so the agent services degrade to safe no-ops exactly as
 * before, when the operations were read from `window.studio.ai`.
 */
@Service()
export class Ai {
  /**
   * Gets the AI-agent operations, or undefined when running outside Electron.
   */
  public readonly client: AiClient | undefined = window.bridge
    ? createClient(window.bridge)
    : undefined;
}
