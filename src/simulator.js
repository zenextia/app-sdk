import { AI_BUDGET_EXHAUSTED, AI_LEVELS, aiRequest, changeListeners, entityClient, fail, fileUpload, isExternalOrigin, uuid, ZenextiaAppError } from "./internal.js";

const TYPES = new Set(["string", "text", "date", "number", "integer", "boolean", "enum", "file"]);
// Device permissions (ADR 0093) are delegated by the portal; the simulator only accepts their declaration.
const PERMISSIONS = new Set(["identity.read", "data.read", "data.write", "device.microphone", "device.camera", "device.screen", "clipboard.write", "ai.generate"]);
const MANIFEST_KEYS = new Set(["schemaVersion", "sdkMajor", "id", "version", "name", "description", "author", "entrypoint", "icon", "permissions", "entities", "externalOrigins", "tools", "linkOrigins"]);
const TOOL_NAME = /^[a-z][a-z0-9_]{0,47}$/;
// ADR 0100 and 0126: what a records tool may do.
const RECORD_OPERATIONS = new Set(["list", "get", "create", "replace", "update", "delete"]);

export function createSimulatedApp({ manifest, member = { id: 0, name: "Local member" }, workspace = { id: 0, name: "Local simulation" }, installationId = crypto.randomUUID(), ai = {} }) {
  installationId = uuid(installationId);
  // ADR 0124: the installation's maximum level and the member's budget, as the
  // platform would apply them. Economy and an untouched budget by default.
  const { maxLevel = "economy", budgetPercentage = null, resetsAt = "2099-01-01T00:00:00.000Z", hardCeilingPercent = 130, ...unknownAi } = ai ?? {};
  if (Object.keys(unknownAi).length || !AI_LEVELS.includes(maxLevel) ||
      (budgetPercentage !== null && (typeof budgetPercentage !== "number" || !Number.isFinite(budgetPercentage) || budgetPercentage < 0)) ||
      typeof resetsAt !== "string" || !Number.isFinite(hardCeilingPercent) || hardCeilingPercent < 90) {
    fail("AI_FACTORY_INPUT_INVALID", "The simulated AI takes maxLevel, budgetPercentage, resetsAt and hardCeilingPercent (90 or more).");
  }
  if (!manifest || manifest.schemaVersion !== 1 || manifest.sdkMajor !== 1) {
    fail("MANIFEST_INVALID", "Simulation requires manifest and SDK major 1.");
  }
  // Freeze the local data contract against subsequent edits of the caller's object.
  manifest = structuredClone(manifest);
  if (Object.keys(manifest).some((key) => !MANIFEST_KEYS.has(key)) ||
      (manifest.permissions !== undefined && !Array.isArray(manifest.permissions)) ||
      (manifest.entities !== undefined && !Array.isArray(manifest.entities)) ||
      (manifest.externalOrigins !== undefined && !Array.isArray(manifest.externalOrigins))) {
    fail("MANIFEST_INVALID", "Expected the closed static manifest profile.");
  }
  const permissions = new Set(manifest.permissions ?? []);
  if (permissions.size !== (manifest.permissions?.length ?? 0) ||
      [...permissions].some((permission) => !PERMISSIONS.has(permission))) {
    fail("MANIFEST_INVALID", "The static profile supports only identity and entity data.");
  }
  // ADR 0093: exact https origins an administrator approves. The simulator
  // checks their shape only; it never contacts them on the application's behalf.
  const origins = manifest.externalOrigins ?? [];
  if (origins.length > 10 || new Set(origins).size !== origins.length ||
      origins.some((origin) => !isExternalOrigin(origin))) {
    fail("MANIFEST_INVALID", "External origins are exact lowercase https://host[:port] values.");
  }
  // ADR 0102: sites the portal opens in a new tab, same shape as external origins.
  const links = manifest.linkOrigins ?? [];
  if (!Array.isArray(links) || links.length > 20 || new Set(links).size !== links.length ||
      links.some((origin) => !isExternalOrigin(origin))) {
    fail("MANIFEST_INVALID", "Link origins are exact lowercase https://host[:port] values.");
  }
  // ADR 0100: tools the assistant calls. The simulator checks their shape
  // only; the platform runs them, never the application.
  const tools = manifest.tools ?? [];
  if (!Array.isArray(tools) || tools.length > 20 ||
      new Set(tools.map((tool) => tool?.name)).size !== tools.length ||
      tools.some((tool) => !tool || !TOOL_NAME.test(tool.name) || !["read", "write"].includes(tool.mode) ||
        !["records", "endpoint"].includes(tool.target?.type) ||
        (tool.target.type === "records" && !RECORD_OPERATIONS.has(tool.target.operation)))) {
    fail("MANIFEST_INVALID", "Tools have a unique lowercase name, a mode and a records (list, get, create, replace, update or delete) or endpoint target.");
  }
  const entities = new Map();
  if ((manifest.entities?.length ?? 0) > 32 || Boolean(manifest.entities?.length) !==
      (permissions.has("data.read") || permissions.has("data.write"))) {
    fail("MANIFEST_INVALID", "Entity declarations and data permissions require each other.");
  }
  for (const entity of manifest.entities ?? []) {
    if (entities.has(entity.entityType) || !Array.isArray(entity.fields) || !entity.fields.length || entity.fields.length > 100) {
      fail("MANIFEST_INVALID", "Entity names must be unique and fields declared.");
    }
    const fields = new Map();
    for (const field of entity.fields) {
      if (fields.has(field.name) || !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(field.name) || !TYPES.has(field.type) ||
          (field.required !== undefined && typeof field.required !== "boolean") ||
          (field.enumValues !== undefined && !Array.isArray(field.enumValues)) ||
          (field.type !== "enum" && field.enumValues?.length) ||
          (field.type === "enum" && (!field.enumValues?.length || field.enumValues.length > 100 ||
            new Set(field.enumValues).size !== field.enumValues.length || field.enumValues.some((value) => typeof value !== "string" || !value.trim() || value.length > 160)))) {
        fail("MANIFEST_INVALID", "Entity fields require unique names and supported types.");
      }
      fields.set(field.name, field);
    }
    // ADR 0101: at most five file fields per entity.
    if ([...fields.values()].filter((field) => field.type === "file").length > 5) {
      fail("MANIFEST_INVALID", "An entity declares at most five file fields.");
    }
    entities.set(entity.entityType, { fields, records: new Map() });
  }
  let closed = false;
  const changes = changeListeners();
  function requirePermission(permission) {
    if (closed) fail("AI_FACTORY_SESSION_INVALID", "The simulated session was revoked.", 401);
    if (!permissions.has(permission)) fail("AI_FACTORY_PERMISSION_DENIED", "The manifest does not request this permission.", 403);
  }

  function validate(entity, data) {
    for (const name of Object.keys(data)) {
      const field = entity.fields.get(name);
      const value = data[name];
      if (!field) fail("AI_FACTORY_ENTITY_INVALID", "The record contains an undeclared field.");
      let valid;
      if (field.type === "file") valid = Boolean(value) && typeof value === "object" && typeof value.fileId === "string";
      else if (field.type === "number") valid = typeof value === "number" && Number.isFinite(value);
      else if (field.type === "integer") valid = Number.isInteger(value);
      else if (field.type === "boolean") valid = typeof value === "boolean";
      else valid = typeof value === "string";
      if (!valid || (field.type === "enum" && !field.enumValues.includes(value))) {
        fail("AI_FACTORY_ENTITY_INVALID", "Record data does not match its declared types.");
      }
    }
    for (const [name, field] of entity.fields) {
      if (field.required && (!Object.hasOwn(data, name) || data[name] === "")) {
        fail("AI_FACTORY_ENTITY_INVALID", "A required record field is missing.");
      }
    }
  }

  // ADR 0101: files kept in memory. A file belongs to one record and goes with it.
  const files = new Map();
  const declaresFiles = [...entities.values()].some((entity) => [...entity.fields.values()].some((field) => field.type === "file"));
  function requireFiles(permission) {
    requirePermission(permission);
    if (!declaresFiles) fail("AI_FACTORY_FILES_NOT_DECLARED", "The manifest declares no file field.", 404);
  }
  function holdFiles(entity, recordId, data) {
    const held = new Set();
    const next = { ...data };
    for (const [name, field] of entity.fields) {
      if (field.type !== "file" || !Object.hasOwn(data, name)) continue;
      const file = files.get(data[name].fileId);
      if (!file || (file.recordId !== null && file.recordId !== recordId) || held.has(file.reference.fileId)) {
        fail("AI_FACTORY_FILE_NOT_AVAILABLE", "A file field names a file of this application that no other record holds.");
      }
      held.add(file.reference.fileId);
      next[name] = { ...file.reference };
    }
    return { next, held };
  }
  function keepFiles(recordId, held) {
    for (const [fileId, file] of files) {
      if (held.has(fileId)) file.recordId = recordId;
      else if (file.recordId === recordId) files.delete(fileId);
    }
  }

  async function execute(operation, name, values) {
    requirePermission(["get", "list"].includes(operation) ? "data.read" : "data.write");
    const entity = entities.get(name);
    if (!entity) fail("AI_FACTORY_ENTITY_NOT_FOUND", "The manifest does not declare that entity.", 404);
    if (operation === "list") {
      const records = [...entity.records.values()].filter((record) => !values.after || record.id > values.after)
        .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      const page = records.slice(0, values.pageSize);
      return structuredClone({ items: page, nextCursor: records.length > values.pageSize ? page.at(-1).id : null });
    }
    if (operation === "create") {
      validate(entity, values.data);
      const now = new Date().toISOString();
      const id = crypto.randomUUID();
      const { next, held } = holdFiles(entity, id, values.data);
      const record = { id, data: next, revision: 1,
        schemaVersionId: "00000000-0000-0000-0000-000000000000", createdAt: now, updatedAt: now };
      entity.records.set(record.id, record);
      keepFiles(id, held);
      return structuredClone(record);
    }
    const record = entity.records.get(values.id);
    if (!record) fail("AI_FACTORY_RECORD_NOT_FOUND", "The record was not found.", 404);
    if (operation === "get") return structuredClone(record);
    if (record.revision !== values.expectedRevision) fail("AI_FACTORY_RECORD_CONFLICT", "Read the record again before changing it.", 409);
    if (operation === "delete") { entity.records.delete(values.id); keepFiles(values.id, new Set()); return undefined; }
    validate(entity, values.data);
    const { next, held } = holdFiles(entity, record.id, values.data);
    const updated = { ...record, data: next, revision: record.revision + 1, updatedAt: new Date().toISOString() };
    entity.records.set(record.id, updated);
    keepFiles(record.id, held);
    return structuredClone(updated);
  }

  return Object.freeze({
    mode: "simulation",
    identity: Object.freeze({
      get: async () => {
        requirePermission("identity.read");
        return structuredClone({ member, workspace, installation: { id: installationId, version: manifest.version } });
      },
      token: async (audience) => {
        requirePermission("identity.read");
        if (!isExternalOrigin(audience) || !origins.includes(audience)) {
          fail("AI_FACTORY_IDENTITY_AUDIENCE_DENIED", "Identity tokens name one of the manifest's externalOrigins.", 403);
        }
        // Zenextia never vouches for a simulated token: verifyIdentityToken returns null for it.
        return { token: `zaf_i_simulated.${crypto.randomUUID()}`, tokenType: "ZenextiaIdentity", audience, expiresIn: 300 };
      },
    }),
    data: Object.freeze({ entity: (name) => entityClient(name, execute), onChange: changes.onChange }),
    // ADR 0126: what the portal does after the assistant changed the records.
    // It changes nothing itself: write to the store first, then call it.
    simulateDataChange: () => { if (!closed) changes.emit(); },
    files: Object.freeze({
      upload: async (blob, options) => {
        requireFiles("data.write");
        const file = fileUpload(blob, options);
        const reference = { fileId: crypto.randomUUID(), name: file.name,
          contentType: file.blob.type || "application/octet-stream", size: file.blob.size };
        files.set(reference.fileId, { reference, blob: file.blob, recordId: null });
        return { ...reference };
      },
      download: async (fileId) => {
        requireFiles("data.read");
        const file = files.get(uuid(fileId));
        if (!file) fail("AI_FACTORY_FILE_NOT_FOUND", "The file was not found.", 404);
        return file.blob;
      },
    }),
    // ADR 0124: no model is called and nothing is charged. The answer is
    // fixed by the request and the simulated budget, so a test can assert it:
    // the lower of the asked level and maxLevel, economy in Mode réduit from
    // 90 %, and the platform's refusal from the hard ceiling.
    ai: Object.freeze({
      generate: async (options) => {
        requirePermission("ai.generate");
        const request = aiRequest(options);
        const percentage = budgetPercentage ?? 0;
        if (percentage >= hardCeilingPercent) {
          throw new ZenextiaAppError(AI_BUDGET_EXHAUSTED,
            "The member's AI budget is used up for applications until it renews.", 429, null, { resetsAt });
        }
        const reducedMode = percentage >= 90;
        const asked = request.level ?? "standard";
        const level = reducedMode ? "economy" : AI_LEVELS[Math.min(AI_LEVELS.indexOf(asked), AI_LEVELS.indexOf(maxLevel))];
        const question = [...request.messages.at(-1).content.trim()].slice(0, 200).join("");
        return {
          text: `[Simulation] Simulated answer to: ${question}`,
          level, maxLevel, reducedMode,
          usage: budgetPercentage === null ? null : { budgetPercentage, resetsAt },
        };
      },
    }),
    session: Object.freeze({ revoke: async () => { closed = true; } }),
  });
}
