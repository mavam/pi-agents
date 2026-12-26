import { expect, test } from "bun:test";
import {
  fauxAssistantMessage,
  registerSessionResourceCleanup,
} from "@earendil-works/pi-ai";
import { trackProviderSessions } from "../../src/host/provider-sessions.js";
import { fauxModels } from "../agents/helpers.js";

test("closing frees what Pi's providers keep for agents, and only for them", async () => {
  const tracked = trackProviderSessions(
    fauxModels(() => fauxAssistantMessage("done")),
  );
  const [model] = tracked.models.getModels();
  if (!model) throw new Error("no faux model");
  const context = { messages: [] };
  await tracked.models
    .streamSimple(model, context, { sessionId: "streamed" })
    .result();
  await tracked.models.completeSimple(model, context, {
    sessionId: "completed",
  });
  await tracked.models.completeSimple(model, context);

  const freed: Array<string | undefined> = [];
  const errors: unknown[] = [];
  const unregister = registerSessionResourceCleanup((session) => {
    freed.push(session);
    if (session === "streamed") throw new Error("broken");
  });
  try {
    tracked.close((error) => errors.push(error));
    tracked.close((error) => errors.push(error));
  } finally {
    unregister();
  }
  // One that fails doesn't keep the others open. Never without a session,
  // which would close the parent's connections too.
  expect(freed).toEqual(["streamed", "completed"]);
  expect(errors).toHaveLength(1);
});
