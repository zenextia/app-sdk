export class ZenextiaAppError extends Error {
  constructor(code, message, status = 0, requestId = null, details = null) {
    super(message);
    this.name = "ZenextiaAppError";
    this.code = code;
    this.status = status;
    this.requestId = requestId;
    // Machine-readable facts of some refusals, such as the date an exhausted
    // AI budget renews (ADR 0124); null otherwise.
    this.details = details;
  }
}

// ADR 0124: the member's AI budget is used up, for applications, until it renews.
export const AI_BUDGET_EXHAUSTED = "AI_FACTORY_AI_BUDGET_EXHAUSTED";

export function isAiBudgetExhausted(error) {
  return error instanceof ZenextiaAppError && error.code === AI_BUDGET_EXHAUSTED &&
    typeof error.details?.resetsAt === "string";
}

export function fail(code, message, status = 422) {
  throw new ZenextiaAppError(code, message, status);
}

export function uuid(value) {
  if (typeof value !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) {
    fail("AI_FACTORY_INPUT_INVALID", "Expected a UUID.");
  }
  return value.toLowerCase();
}

export function apiBase(apiOrigin) {
  try {
    const base = new URL(apiOrigin);
    if (base.protocol !== "https:" || base.username || base.password || base.pathname !== "/" || base.search || base.hash) throw new TypeError();
    return base.origin;
  } catch {
    fail("AI_FACTORY_INPUT_INVALID", "Expected the HTTPS platform API origin.");
  }
}

// ADR 0093: an exact lowercase https origin, with no path, wildcard or default port.
const EXTERNAL_ORIGIN = /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9](?::[1-9][0-9]{0,4})?$/;

export function isExternalOrigin(value) {
  if (typeof value !== "string" || value.length > 253 || !EXTERNAL_ORIGIN.test(value)) return false;
  const port = /:(\d+)$/.exec(value)?.[1];
  return port === undefined || (port !== "443" && Number(port) <= 65535);
}

export function externalOrigin(value) {
  if (!isExternalOrigin(value)) fail("AI_FACTORY_INPUT_INVALID", "Expected an exact https origin from externalOrigins.");
  return value;
}

export function entityName(value) {
  if (typeof value !== "string" || !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(value)) {
    fail("AI_FACTORY_INPUT_INVALID", "Expected a declared entity name.");
  }
  return value;
}

export function revision(value) {
  if (!Number.isInteger(value) || value < 1 || value > 2147483647) {
    fail("AI_FACTORY_REVISION_REQUIRED", "Expected a positive record revision.");
  }
  return value;
}

export function pageOptions({ after, pageSize = 25 } = {}) {
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    fail("AI_FACTORY_PAGE_INVALID", "Page size must be between 1 and 100.");
  }
  return { after: after == null ? null : uuid(after), pageSize };
}

// ADR 0101: one file kept by Zenextia, at most 8 MiB.
export const MAX_FILE_BYTES = 8 * 1024 * 1024;

export function fileUpload(blob, { name } = {}) {
  if (!(blob instanceof Blob)) fail("AI_FACTORY_FILE_INVALID", "Expected a Blob or a File.");
  if (blob.size < 1) fail("AI_FACTORY_FILE_EMPTY", "A file must not be empty.");
  if (blob.size > MAX_FILE_BYTES) fail("AI_FACTORY_FILE_TOO_LARGE", "A file is at most 8 MB.", 413);
  name = name ?? blob.name ?? "file";
  if (typeof name !== "string" || !name.trim() || name.length > 255) {
    fail("AI_FACTORY_FILE_INVALID", "A file name has 1 to 255 characters.");
  }
  return { blob, name };
}

export function encodeData(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    fail("AI_FACTORY_ENTITY_INVALID", "Record data must be an object.");
  }
  let text;
  try {
    text = JSON.stringify(data, (_key, value) => {
      if (typeof value === "number" && !Number.isFinite(value)) throw new TypeError();
      if (typeof value === "string" && (/\u0000/.test(value) || /[\uD800-\uDFFF]/u.test(value))) throw new TypeError();
      if (["function", "symbol", "bigint"].includes(typeof value)) throw new TypeError();
      return value;
    });
    const value = JSON.parse(text);
    if (!value || Array.isArray(value) || typeof value !== "object") throw new TypeError();
  } catch {
    fail("AI_FACTORY_ENTITY_INVALID", "Record data must contain valid JSON values.");
  }
  if (new TextEncoder().encode(text).byteLength > 32768) {
    fail("AI_FACTORY_RECORD_TOO_LARGE", "Record data exceeds 32 KiB.", 413);
  }
  return text;
}

export function entityClient(name, execute) {
  entityName(name);
  return Object.freeze({
    list: async (options) => execute("list", name, pageOptions(options)),
    get: async (id) => execute("get", name, { id: uuid(id) }),
    create: async (data) => execute("create", name, { data: JSON.parse(encodeData(data)) }),
    replace: async (id, data, expectedRevision) => execute("replace", name, {
      id: uuid(id), data: JSON.parse(encodeData(data)), expectedRevision: revision(expectedRevision),
    }),
    delete: async (id, expectedRevision) => execute("delete", name, {
      id: uuid(id), expectedRevision: revision(expectedRevision),
    }),
  });
}

// ADR 0126: listeners told that records changed outside the application. One
// that throws is reported and never stops the others.
export function changeListeners() {
  const listeners = new Set();
  return Object.freeze({
    onChange(listener) {
      if (typeof listener !== "function") fail("AI_FACTORY_INPUT_INVALID", "Expected a listener function.");
      const entry = { listener };
      listeners.add(entry);
      return () => { listeners.delete(entry); };
    },
    emit() {
      for (const { listener } of [...listeners]) {
        try { listener(); } catch (error) { globalThis.reportError?.(error); }
      }
    },
  });
}

// ADR 0124: one question to the platform's AI. The platform checks the same
// bounds; these refuse an oversized exchange before it leaves the page.
export const AI_LIMITS = Object.freeze({
  messages: 20, systemCharacters: 8000, messageCharacters: 16000,
  totalCharacters: 48000, maxTokens: 4096, defaultMaxTokens: 1024,
});
// Levels, lowest first. The platform maps each to models; the application never names one.
export const AI_LEVELS = Object.freeze(["economy", "standard", "premium"]);
// Deprecated: the first contract's `model` alias, mapped to its level.
const DEPRECATED_MODELS = Object.freeze({ default: "standard", economy: "economy" });

// Characters as the platform counts them: code points, not UTF-16 units.
const characters = (text) => [...text].length;

export function aiRequest(options) {
  const { system, messages, maxTokens = AI_LIMITS.defaultMaxTokens, level, model, ...rest } = options ?? {};
  const invalid = (message) => fail("AI_FACTORY_AI_REQUEST_INVALID", message);
  if (Object.keys(rest).length) invalid("An AI request has system, messages, maxTokens and level only.");
  if (system !== undefined && system !== null &&
      (typeof system !== "string" || characters(system) > AI_LIMITS.systemCharacters || system.includes("\u0000"))) {
    invalid("The system text is a string of at most 8,000 characters.");
  }
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > AI_LIMITS.messages) {
    invalid("An AI request has 1 to 20 messages.");
  }
  const exchange = messages.map((message) => {
    if (!message || typeof message !== "object" || Object.keys(message).some((key) => key !== "role" && key !== "content") ||
        !["user", "assistant"].includes(message.role) || typeof message.content !== "string" ||
        !message.content.trim() || message.content.includes("\u0000") ||
        characters(message.content) > AI_LIMITS.messageCharacters) {
      invalid("A message has a user or assistant role and 1 to 16,000 characters of text.");
    }
    return { role: message.role, content: message.content };
  });
  if (exchange.at(-1).role !== "user") invalid("The last message is the member's.");
  const total = characters(system ?? "") + exchange.reduce((sum, message) => sum + characters(message.content), 0);
  if (total > AI_LIMITS.totalCharacters) invalid("The exchange exceeds 48,000 characters.");
  if (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > AI_LIMITS.maxTokens) {
    invalid("maxTokens is an integer from 1 to 4,096.");
  }
  if (level !== undefined && model !== undefined) invalid("Send level only; model is its deprecated alias.");
  if (level !== undefined && !AI_LEVELS.includes(level)) invalid('The level is "economy", "standard" or "premium".');
  if (model !== undefined && !Object.hasOwn(DEPRECATED_MODELS, model)) invalid('The deprecated model is "default" or "economy"; send level instead.');
  const requested = level ?? (model === undefined ? undefined : DEPRECATED_MODELS[model]);
  return { ...(system == null ? {} : { system }), messages: exchange, maxTokens, ...(requested ? { level: requested } : {}) };
}
