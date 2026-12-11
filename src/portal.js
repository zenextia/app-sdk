import { createAppClient } from "./client.js";
import { changeListeners, fail } from "./internal.js";

/** Connect only through the platform context supplied on the application origin. */
export async function connectToPortal() {
  const bridge = globalThis.__ZENEXTIA_HOST__;
  if (!bridge || bridge.schemaVersion !== 1 || typeof bridge.getAccessToken !== "function" ||
      typeof bridge.disconnect !== "function") {
    fail("AI_FACTORY_BRIDGE_REQUIRED", "Open this application from its Workspace portal.", 401);
  }
  await bridge.getAccessToken();
  const client = createAppClient({ apiOrigin: bridge.apiOrigin, installationId: bridge.installationId,
    accessToken: () => bridge.getAccessToken() });
  // ADR 0126: the platform context checks the portal's message (its window,
  // its origin, the frame nonce) and calls back; nothing is checked again here.
  const changes = changeListeners();
  const unsubscribe = typeof bridge.onDataChange === "function" ? bridge.onDataChange(changes.emit) : null;
  return Object.freeze({ ...client,
    data: Object.freeze({ ...client.data, onChange: changes.onChange }),
    session: Object.freeze({ revoke: async () => {
      try { await client.session.revoke(); } finally { if (typeof unsubscribe === "function") unsubscribe(); bridge.disconnect(); }
    } }) });
}
