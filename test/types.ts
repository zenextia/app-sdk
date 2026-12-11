import { createAppClient, createSimulatedApp, isAiBudgetExhausted, verifyIdentityToken, type AiAnswer, type AiLevel, type AppManifest, type DataRecord, type IdentityToken } from "@zenextia/app-sdk";

interface Ticket { title: string; status?: "open" | "closed" }
const app = createAppClient({
  apiOrigin: "https://api.example.com", installationId: "00000000-0000-0000-0000-000000000001",
  accessToken: async () => "zaf_s_" + "a".repeat(43),
});
const ticket: DataRecord<Ticket> = await app.data.entity<Ticket>("ticket").create({ title: "Typed" });
await app.data.entity<Ticket>("ticket").replace(ticket.id, { title: "Edited", status: "closed" }, ticket.revision);
// @ts-expect-error A replacement cannot omit its expected revision.
app.data.entity<Ticket>("ticket").replace(ticket.id, { title: "Stale" });
// @ts-expect-error Business data follows the application's declared type.
app.data.entity<Ticket>("ticket").create({ title: 1 });
declare const manifest: AppManifest;
const simulated = createSimulatedApp({ manifest });
const mode: "live" | "simulation" = simulated.mode;
void mode;
const kept = await app.files.upload(new Blob(["TEST"]), { name: "TEST.txt" });
const keptId: string = kept.fileId;
const bytes: Blob = await app.files.download(keptId);
void bytes;
const proof: IdentityToken = await app.identity.token("https://api.example.org");
const verified = await verifyIdentityToken({
  apiOrigin: "https://api.example.com", installationId: "00000000-0000-0000-0000-000000000001",
  audience: "https://api.example.org", token: proof.token,
});
const memberId: number | undefined = verified?.member.id;
void memberId;
const toolCall = await verifyIdentityToken({
  apiOrigin: "https://api.example.com", installationId: "00000000-0000-0000-0000-000000000001",
  audience: "https://api.example.org", token: proof.token, tool: "deposer_facture",
});
const callId: string | undefined = toolCall?.tool?.callId;
void callId;
const answer: AiAnswer = await app.ai.generate({ system: "Be brief.", messages: [{ role: "user", content: "Hi" }], maxTokens: 256 });
const answerText: string = answer.text;
const budget: number | undefined = answer.usage?.budgetPercentage;
void answerText; void budget;
// @ts-expect-error The model is an alias the platform resolves, never a provider name.
app.ai.generate({ messages: [{ role: "user", content: "Hi" }], model: "gpt-4o" });
// @ts-expect-error A level is economy, standard or premium, never a model.
app.ai.generate({ messages: [{ role: "user", content: "Hi" }], level: "gpt-4o" });
const ran: AiLevel = (await app.ai.generate({ messages: [{ role: "user", content: "Hi" }], level: "premium" })).level;
void ran;
try {
  await app.ai.generate({ messages: [{ role: "user", content: "Hi" }] });
} catch (error) {
  if (isAiBudgetExhausted(error)) { const renews: string = error.details.resetsAt; void renews; }
}
createSimulatedApp({ manifest: { name: "x" } as AppManifest, ai: { maxLevel: "standard", budgetPercentage: 95 } });
// @ts-expect-error A message speaks as the member or the assistant only.
app.ai.generate({ messages: [{ role: "system", content: "Hi" }] });
const stopListening: () => void = app.data.onChange(() => { void app.data.entity<Ticket>("ticket").list(); });
stopListening();
simulated.simulateDataChange();
// @ts-expect-error Only the simulator can pretend the portal reported a change.
app.simulateDataChange();
const withLinks: AppManifest = { ...manifest, linkOrigins: ["https://www.linkedin.com"], tools: [
  { name: "update_ticket", description: "Change a ticket.", mode: "write", target: { type: "records", entityType: "ticket", operation: "update" } },
  { name: "delete_ticket", description: "Remove a ticket.", mode: "write", target: { type: "records", entityType: "ticket", operation: "delete" } },
] };
void withLinks;
// @ts-expect-error A records tool runs one of the six operations.
const unknownOperation: AppManifest["tools"] = [{ name: "x", description: "x", mode: "write", target: { type: "records", entityType: "ticket", operation: "patch" } }];
void unknownOperation;
