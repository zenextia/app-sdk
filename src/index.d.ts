export type AppPermission =
  | "identity.read" | "data.read" | "data.write"
  | "device.microphone" | "device.camera" | "device.screen" | "clipboard.write"
  /** The platform's AI, charged to the AI budget of the member using the application (ADR 0124). */
  | "ai.generate";
export type EntityFieldType = "string" | "text" | "number" | "integer" | "boolean" | "date" | "enum" | "file";
/** What a record holds for a `file` field (ADR 0101). To write one, `{ fileId }` is enough. */
export interface FileReference { fileId: string; name: string; contentType: string; size: number }
export interface EntityField {
  name: string; label: string; type: EntityFieldType;
  required?: boolean; enumValues?: readonly string[];
}
export interface AppManifest {
  schemaVersion: 1; sdkMajor: 1; id: string; version: string;
  name: string; description: string; author: string;
  entrypoint?: string; icon?: string | null;
  permissions?: readonly AppPermission[];
  entities?: readonly { entityType: string; label: string; fields: readonly EntityField[] }[];
  /** Exact https origins the administrator approves (ADR 0093). */
  externalOrigins?: readonly string[];
  /** Exact https origins of sites the portal may open in a new tab with `openUrl` (ADR 0102). */
  linkOrigins?: readonly string[];
  /** Tools the assistant may call for a member, once an administrator approved them (ADR 0100). */
  tools?: readonly AppTool[];
}
export interface AppToolParameter {
  name: string; label: string;
  type: "string" | "text" | "number" | "integer" | "boolean" | "date" | "enum" | "file";
  description?: string; required?: boolean; multiple?: boolean; enumValues?: readonly string[];
}
export interface AppTool {
  name: string; description: string; mode: "read" | "write";
  /** What the member reads on the approval card (80 characters at most); the name stands in without one. */
  title?: string;
  input?: readonly AppToolParameter[];
  target:
    /** `update` changes only the fields the assistant gives; `delete` removes one record (ADR 0126). */
    | { type: "records"; entityType: string; operation: "list" | "get" | "create" | "replace" | "update" | "delete" }
    | { type: "endpoint"; url: string };
}
export interface AppIdentity {
  member: { id: number; name: string | null };
  workspace: { id: number; name: string | null };
  installation: { id: string; version: string };
}
/** A five-minute proof of the member for one approved back-end (ADR 0094). */
export interface IdentityToken {
  token: string; tokenType: "ZenextiaIdentity"; audience: string; expiresIn: number;
}
/** What Zenextia vouches for when a back-end checks an identity token. */
export interface VerifiedIdentity {
  active: true; audience: string; expiresAt: string;
  installationId: string; versionId: string; preview: boolean; appOrigin: string;
  member: { id: number; name: string | null };
  workspace: { id: number; name: string | null };
  /** Present when Zenextia calls a tool's endpoint for the member (ADR 0100). */
  tool?: { name: string; mode: "read" | "write"; callId: string };
}
export interface DataRecord<T extends object = Record<string, unknown>> {
  id: string; data: T; revision: number; schemaVersionId: string;
  createdAt: string; updatedAt: string;
}
export interface DataPage<T extends object = Record<string, unknown>> {
  items: DataRecord<T>[]; nextCursor: string | null;
}
export interface EntityClient<T extends object> {
  list(options?: { after?: string | null; pageSize?: number }): Promise<DataPage<T>>;
  get(id: string): Promise<DataRecord<T>>;
  create(data: T): Promise<DataRecord<T>>;
  replace(id: string, data: T, expectedRevision: number): Promise<DataRecord<T>>;
  delete(id: string, expectedRevision: number): Promise<void>;
}
/** One turn of the exchange sent to the platform's AI. */
export interface AiMessage { role: "user" | "assistant"; content: string }
export interface AiRequest {
  /** Instructions for the model, at most 8,000 characters. */
  system?: string | null;
  /** 1 to 20 messages, the last one the member's; 48,000 characters in all. */
  messages: readonly AiMessage[];
  /** Longest answer, 1 to 4,096 tokens; 1,024 by default. */
  maxTokens?: number;
  /**
   * The level asked for; "standard" by default. The platform runs the lower of
   * this and the installation's maximum level, set by the Workspace
   * administrator ("economy" until they change it), and "economy" in Mode réduit.
   */
  level?: AiLevel;
  /**
   * @deprecated Send `level` instead. "default" is read as "standard" and
   * "economy" as "economy". Not both `level` and `model`.
   */
  model?: "default" | "economy";
}
/** How capable, and how costly for the member's budget, the platform's AI is. Never a model name. */
export type AiLevel = "economy" | "standard" | "premium";
export interface AiAnswer {
  text: string;
  /** The level that answered: the one allowed, or a lower one the Workspace's AI policy permits. */
  level: AiLevel;
  /** The installation's maximum level, set by the Workspace administrator. */
  maxLevel: AiLevel;
  /** True when the member has used 90 % of their AI budget and the platform ran "economy". */
  reducedMode: boolean;
  /** The member's AI budget after the call; null when it could not be read. */
  usage: { budgetPercentage: number; resetsAt: string } | null;
}
export interface AppClient {
  readonly mode: "live" | "simulation";
  readonly identity: {
    get(): Promise<AppIdentity>;
    /** Needs identity.read; `audience` is one of the approved externalOrigins. */
    token(audience: string): Promise<IdentityToken>;
  };
  readonly data: {
    entity<T extends object = Record<string, unknown>>(name: string): EntityClient<T>;
    /**
     * Calls `listener` when the portal says the application's records changed
     * outside it: the assistant ran one of its write tools (ADR 0126). No data
     * comes with it: read again what the screen shows. Returns the function
     * that stops listening. Only an application opened from the portal
     * (`connectToPortal`) is told; a change made from another device or an
     * external agent sends nothing.
     */
    onChange(listener: () => void): () => void;
  };
  /** Files kept by Zenextia for a record's `file` field: 8 MB at most, held by one record. */
  readonly files: {
    /** Needs data.write. The reference goes in a record; an upload no record takes is removed after a day. */
    upload(blob: Blob, options?: { name?: string }): Promise<FileReference>;
    /** Needs data.read. */
    download(fileId: string): Promise<Blob>;
  };
  /** Needs ai.generate. No streaming and no tools; the simulator answers without a model. */
  readonly ai: { generate(request: AiRequest): Promise<AiAnswer> };
  readonly session: { revoke(): Promise<void> };
}
export class ZenextiaAppError extends Error {
  readonly code: string; readonly status: number; readonly requestId: string | null;
  /** Machine-readable facts some refusals carry, such as `resetsAt` for an exhausted AI budget; else null. */
  readonly details: unknown;
  constructor(code: string, message: string, status?: number, requestId?: string | null, details?: unknown);
}
/**
 * The member's AI budget has reached the platform's ceiling for applications
 * (HTTP 429): nothing was generated or charged until the budget renews at
 * `details.resetsAt`. The member's chat is not stopped by it.
 */
export type AiBudgetExhaustedError = ZenextiaAppError & {
  readonly code: "AI_FACTORY_AI_BUDGET_EXHAUSTED"; readonly status: 429;
  readonly details: { readonly resetsAt: string };
};
export function isAiBudgetExhausted(error: unknown): error is AiBudgetExhaustedError;
export function createAppClient(options: {
  apiOrigin: string; installationId: string;
  accessToken: string | (() => string | Promise<string>); fetch?: typeof globalThis.fetch;
}): AppClient;
export function connectToPortal(): Promise<AppClient>;
/**
 * Opens a link in a new tab. Inside Zenextia the portal opens it, for a site
 * listed in the manifest's `linkOrigins` (or `externalOrigins`) and approved
 * by the administrator. Returns false for an address that is not http(s).
 */
export function openUrl(url: string | URL): boolean;

/** On the author's back-end: has Zenextia check an identity token; null when it is not valid. */
export function verifyIdentityToken(options: {
  apiOrigin: string; installationId: string; audience: string; token: string;
  /** On a route that serves a tool: accept only a call Zenextia makes for that tool. */
  tool?: string;
  fetch?: typeof globalThis.fetch;
}): Promise<VerifiedIdentity | null>;
export function createSimulatedApp(options: {
  manifest: AppManifest; installationId?: string;
  member?: AppIdentity["member"]; workspace?: AppIdentity["workspace"];
  /**
   * How the simulated `ai.generate` behaves: the installation's maximum level
   * ("economy" by default), the member's budget percentage (none by default),
   * its renewal date, and the ceiling from which calls are refused (130).
   */
  ai?: { maxLevel?: AiLevel; budgetPercentage?: number | null; resetsAt?: string; hardCeilingPercent?: number };
}): SimulatedAppClient;
export interface SimulatedAppClient extends AppClient {
  /** Calls the `data.onChange` listeners, as the portal does after the assistant changed the records. */
  simulateDataChange(): void;
}
