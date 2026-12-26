/**
 * What providers keep per agent between model requests, such as OpenAI
 * Codex's cached WebSocket. pi-durable frees it when the harness closes, but
 * through the pi-ai copy installed beside it, while the parent's models come
 * from Pi's own copy, which holds the connections. An open one keeps `pi -p`
 * from exiting until the connection's idle timeout, five minutes later.
 */

import { cleanupSessionResources, type Models } from "@earendil-works/pi-ai";

export interface ProviderSessions {
  /** `models`, noting the provider session of each request. */
  models: Models;
  /** Free what Pi's providers keep for these sessions, and only these: the
   * parent's session may go on. After the harness closed, so no request
   * opens a connection again. */
  close(onError: (error: unknown) => void): void;
}

export function trackProviderSessions(models: Models): ProviderSessions {
  const sessions = new Set<string>();
  const streamSimple: Models["streamSimple"] = (model, context, options) => {
    if (options?.sessionId) sessions.add(options.sessionId);
    return models.streamSimple(model, context, options);
  };
  const completeSimple: Models["completeSimple"] = (
    model,
    context,
    options,
  ) => {
    if (options?.sessionId) sessions.add(options.sessionId);
    return models.completeSimple(model, context, options);
  };
  return {
    models: new Proxy(models, {
      get(target, key) {
        if (key === "streamSimple") return streamSimple;
        if (key === "completeSimple") return completeSimple;
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }),
    close(onError) {
      for (const session of sessions) {
        try {
          cleanupSessionResources(session);
        } catch (error) {
          onError(error);
        }
      }
      sessions.clear();
    },
  };
}
