import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import type { ReadTool } from '../features/ai/toolCatalog';
import type { ReadOutput } from '../features/ai/toolGateway';

export type ChatGptStatus =
  | "disconnected"
  | "connecting"
  | "connected"
  | "planUsageDenied"
  | "reconnectRequired"
  | "limitReached";

export interface ChatGptAccountChoice {
  id: string;
  email: string | null;
  workspace: string | null;
}

export interface ChatGptSessionSummary {
  status: ChatGptStatus;
  email: string | null;
  workspace: string | null;
  activeProfileId: string | null;
  profiles: ChatGptAccountChoice[];
  planUsageEnabled: boolean;
  remoteRevocationConfirmed: boolean | null;
}

export interface ChatGptModel {
  slug: string;
  displayName: string;
}

type AppSession = { access_token: string; user: { id: string } };
let appSession: (AppSession & { logoutOnly: boolean }) | null = null;
let loggingOut = false;
let sessionGeneration = 0;

// Supabase owns the token lifecycle. Keep only the current proof in memory.
export function observeChatGptAppSession(event: string, session: AppSession | null): void {
  if (!session || event === "SIGNED_OUT") {
    if (event === "SIGNED_OUT") loggingOut = false;
    void invalidateAppSession().catch(() => {});
    return;
  }
  if (loggingOut) return;
  const enteringRecovery = event === "PASSWORD_RECOVERY";
  const logoutOnly = enteringRecovery || (appSession?.logoutOnly === true && event !== "USER_UPDATED");
  if (appSession && (appSession.user.id !== session.user.id || (enteringRecovery && !appSession.logoutOnly))) {
    void invalidateAppSession().catch(() => {});
  }
  appSession = { access_token: session.access_token, user: { id: session.user.id }, logoutOnly };
}

export async function lockChatGptAppSession(): Promise<void> {
  loggingOut = true;
  ++sessionGeneration;
  const previous = appSession;
  // Keep the proof available only for retry until the vault confirms logout.
  await revokeNativeSession(previous);
  if (appSession === previous) appSession = null;
}

async function invalidateAppSession(): Promise<void> {
  const previous = appSession;
  ++sessionGeneration;
  appSession = null;
  await revokeNativeSession(previous);
}

async function revokeNativeSession(previous: AppSession | null): Promise<void> {
  if (previous && isTauri()) {
    await invoke("app_session_signed_out", { accessToken: previous.access_token });
  }
}

async function authenticatedInvoke<T>(
  command: string, organizationId: string, args: Record<string, unknown> | (() => Record<string, unknown>) = {},
): Promise<T> {
  const accessToken = appSession?.access_token;
  if (loggingOut || appSession?.logoutOnly || !accessToken) throw new Error("Sessão do aplicativo necessária.");
  const proof = { accessToken, publishableKey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY };
  const generation = sessionGeneration;
  const payload = typeof args === "function" ? args() : args;
  const result = await invoke<T>(command, { ...payload, organizationId, proof });
  if (generation !== sessionGeneration) throw new Error("Sessão do aplicativo encerrada.");
  return result;
}

export const chatGptSession = (organizationId: string) =>
  authenticatedInvoke<ChatGptSessionSummary>("chatgpt_session", organizationId);

export const chatGptSignIn = (
  organizationId: string, options: { profileId?: string; newAccount?: boolean; consent?: boolean } = {},
) => authenticatedInvoke<ChatGptSessionSummary>("chatgpt_sign_in", organizationId, options);

export const chatGptDisconnect = (organizationId: string) =>
  authenticatedInvoke<ChatGptSessionSummary>("chatgpt_disconnect", organizationId);

export const chatGptListModels = (
  organizationId: string, options: { expectedActiveProfileId?: string; recoverLimit?: boolean } = {},
) => authenticatedInvoke<ChatGptModel[]>("chatgpt_list_models", organizationId, options);

export type ChatMessage = { role: "user" | "assistant"; content: string };
type FunctionCall = { callId: string; namespace?: string; name: string; arguments: Record<string, unknown> };
type AssistantContent = { type: "output_text"; text: string } | { type: "refusal"; refusal: string };
type ProviderItem =
  | ({ type: "function_call"; id?: string } & FunctionCall)
  | { type: "reasoning"; id: string; summary: []; encryptedContent?: string }
  | { type: "message"; role: "assistant"; id: string; phase?: "commentary" | "final_answer"; content: AssistantContent[] };
type ReadRound = { items: ProviderItem[] };
type ActionProposalOutput = {
  status: 'proposed';
  trust: 'trusted_preview';
  proposal_id: string;
  proposal_hash: string;
  preview: Record<string, unknown>;
};

export type ResponseEvent = { type: "text"; delta: string } | ({ type: "toolCall" } & FunctionCall);
export type ChatAttachment = { name: string; mime: string; data: string };
export type ResponseRequest = {
  attachments?: ChatAttachment[];
  expectedUserId?: string;
  expectedActiveProfileId: string;
  retryAfterLimit?: boolean;
  model: string;
  messages: ChatMessage[];
  operationalContext?: string;
  tools?: ReadTool[];
  continuation?: ReadRound & { outputs: { callId: string; output: ReadOutput | ActionProposalOutput }[] };
};

export function chatGptRespond(
  organizationId: string, requestId: string,
  { expectedUserId, ...request }: ResponseRequest,
  onEvent: (event: ResponseEvent) => void,
) {
  const generation = sessionGeneration;
  return authenticatedInvoke<string | ReadRound>("chatgpt_respond", organizationId, () => {
    if (expectedUserId !== undefined && appSession?.user.id !== expectedUserId) throw 'unauthenticated';
    const events = new Channel<ResponseEvent>();
    events.onmessage = event => {
      if (generation === sessionGeneration && !loggingOut) onEvent(event);
    };
    return { requestId, request, events };
  });
}

export const chatGptCancel = (requestId: string) => invoke<void>("chatgpt_cancel", { requestId });
