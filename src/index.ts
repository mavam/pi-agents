/**
 * pi-agents: durable, named agents for Pi, running in-process on pi-durable.
 * This entry point wires the session host, the parent (Pi's session), the
 * parent tools, and the TUI surfaces.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { registerCommands } from "./pi/commands.js";
import { AgentStatePublisher } from "./pi/events.js";
import { registerMessageRenderers } from "./pi/messages.js";
import { leaveNotice, notify, pausedNotice, takeNotice } from "./pi/notify.js";
import { PiParent } from "./pi/parent.js";
import { buildSystemPromptAppendix, profileCatalog } from "./pi/prompt.js";
import { SessionHost } from "./pi/session.js";
import { isTrusted } from "./pi/spawn.js";
import { registerAgentTools } from "./pi/tools.js";
import {
  MessageTranscript,
  registerMessageEntryRenderer,
} from "./pi/transcript.js";
import { UsageRecorder } from "./pi/usage.js";
import { FocusController } from "./ui/focus.js";
import { FancyFooterReporter } from "./ui/footer.js";
import { statusOf } from "./ui/format.js";
import { AgentPanel } from "./ui/panel.js";

function canonicalPath(file: string): string {
  try {
    return fs.realpathSync.native(file);
  } catch {
    return path.resolve(file);
  }
}

/** Whether two session file paths point to the same session file. */
function sameSessionFile(
  current: string | undefined,
  target: string | undefined,
): boolean {
  return (
    current !== undefined &&
    target !== undefined &&
    canonicalPath(current) === canonicalPath(target)
  );
}

export default function agentExtension(pi: ExtensionAPI): void {
  const parent = new PiParent(pi);
  const host = new SessionHost(parent, {
    events: pi.events,
    appendUsage: (record) => pi.appendUsage(record),
  });
  const panel = new AgentPanel(host);
  const focus = new FocusController(host, panel);
  const state = new AgentStatePublisher(
    pi.events,
    () => host.current()?.list() ?? [],
    () =>
      focus.isPaneOpen() &&
      (host.current()?.pendingDeliveries().length ?? 0) > 0,
  );
  const transcript = new MessageTranscript(pi);
  const usage = new UsageRecorder(pi, (problem, ctx) =>
    notify(ctx, `pi-agents: ${problem}`),
  );
  // The footer counts Pi's agents: open ones, and closed ones that
  // messaging opens again. Agents that agents spawned belong to their
  // agent, so closed ones drop out.
  const footer = new FancyFooterReporter(pi, () => {
    const service = host.current();
    if (!service) return [];
    const helperGraphs = new Set(
      service
        .graphs({ includeClosed: true })
        .filter((graph) => graph.owner)
        .map((graph) => graph.id),
    );
    return service
      .list({ includeClosed: true })
      .filter(
        (agent) =>
          statusOf(agent) !== "closed" ||
          !agent.graph ||
          !helperGraphs.has(agent.graph),
      );
  });

  // A click on a panel row attaches, like ⏎.
  panel.onAttach = (agentId) => focus.attachTo(agentId);
  // While the user is attached to an agent, nothing wakes the parent.
  parent.setBlocked(() => focus.isPaneOpen());
  focus.onPaneOpened = () => state.update();
  focus.onPaneClosed = (ctx) => {
    state.update();
    parent.setContext(ctx);
    parent.notify();
  };
  host.subscribe(() => {
    state.update();
    panel.update();
    footer.update();
    // Messages sent before messaging was turned off still get their cards,
    // also those a crash left behind and the service delivers at start.
    transcript.sync(host.current()?.messages() ?? []);
    // Pi's session totals count what agents used, once committed.
    usage.sync(host.current()?.modelUsage() ?? []);
  });

  registerMessageRenderers(pi);
  registerMessageEntryRenderer(pi);
  // Pi opens the target file before awaiting session_shutdown handlers. Pause
  // usage recording on session_before_switch when replacing with the same file
  // so no live refresh or twin write can land behind the incoming snapshot
  // while earlier shutdown handlers run (even if input arrives meanwhile). If
  // another extension cancels the switch, a later non-same-file shutdown
  // resumes and flushes everything.
  pi.on("session_before_switch", (event, ctx) => {
    // Flush anything held across a previously cancelled same-file switch
    // before Pi snapshots the target file.
    if (usage.resume()) {
      const service = host.current();
      if (service) usage.sync(service.modelUsage());
    }
    host.setUsageHeld(false);
    if (
      sameSessionFile(
        ctx.sessionManager.getSessionFile(),
        event.targetSessionFile,
      )
    ) {
      usage.pause();
      host.setUsageHeld(true);
    }
  });

  // A steer ends waits for agents, so Pi doesn't hold it back.
  pi.on("input", (event) => {
    if (event.streamingBehavior === "steer") parent.steer();
    return { action: "continue" };
  });
  registerAgentTools(pi, host);
  parent.listen();
  registerCommands(pi, { host, panel, focus });
  pi.registerShortcut("ctrl+q", {
    description: "Focus the pi-agents panel",
    handler: (ctx) => focus.focusPanel(ctx),
  });

  const track = (ctx: ExtensionContext): void => {
    host.setContext(ctx);
    parent.setContext(ctx);
  };

  // Profile problems are reported once per session, not on every turn.
  const reported = new Set<string>();
  pi.on("before_agent_start", async (event, ctx) => {
    track(ctx);
    const { profiles, issues } = await profileCatalog(
      ctx.cwd,
      isTrusted(ctx),
      ctx.modelRegistry.getAvailable(),
      host.skills.get,
      host.packages.get,
    );
    const fresh = issues.filter((issue) => !reported.has(issue));
    for (const issue of fresh) reported.add(issue);
    if (fresh.length > 0 && ctx.hasUI)
      ctx.ui.notify(
        `pi-agents ignores these profiles:\n${fresh.join("\n")}`,
        "warning",
      );
    const appendix = buildSystemPromptAppendix(
      profiles,
      ctx.scopedModels,
      ctx.mode === "print" || ctx.mode === "json",
    );
    // A section, unlike a returned systemPrompt, keeps the prompt cache.
    event.systemPromptOptions.sections["pi-agents"] = appendix;
  });

  pi.on("session_start", async (_event, ctx) => {
    track(ctx);
    // Agents the previous session paused: tell the user, and Pi, so it
    // doesn't assume they still work.
    const sessionFile = ctx.sessionManager.getSessionFile();
    const paused = sessionFile ? takeNotice(sessionFile) : undefined;
    if (paused) {
      notify(ctx, paused, "warning");
      pi.sendMessage({
        customType: "pi-agents-paused",
        content: paused,
        display: true,
      });
    }
    focus.install(ctx);
    panel.update(ctx);
    transcript.start(ctx);
    usage.start(ctx);
    const sessionId = ctx.sessionManager.getSessionId();
    const restored = host.start(ctx);
    const generation = host.generation;
    const finish = () => {
      // A newer session took over meanwhile.
      if (host.generation !== generation) return;
      state.start(sessionId);
      panel.update(ctx);
      footer.update();
      parent.notify();
    };
    // In Pi's terminal, a resumed session's agents open in the background,
    // so Pi starts without waiting for them or their MCP servers. Other
    // modes wait, so a run sees what its agents deliver.
    if (ctx.mode === "tui")
      void restored.then(finish, (error) => {
        if (host.generation === generation)
          notify(
            ctx,
            `pi-agents: ${error instanceof Error ? error.message : String(error)}`,
          );
      });
    else {
      await restored;
      finish();
    }
  });

  pi.on("agent_start", (_event, ctx) => track(ctx));

  pi.on("session_shutdown", async (event, ctx) => {
    // Switching away pauses this session's agents; the next session tells
    // about them. Quitting pauses them too, but then nobody is left to tell.
    const service = host.current();
    // Agents of a session without a file end with it; there's nothing to
    // resume.
    if (
      service &&
      ctx.sessionManager.getSessionFile() &&
      event.targetSessionFile &&
      event.reason !== "reload"
    ) {
      const notice = pausedNotice(service.list(), service.graphs());
      if (notice) {
        try {
          leaveNotice(event.targetSessionFile, notice);
        } catch {
          notify(ctx, notice, "warning");
        }
      }
    }
    state.dispose();
    focus.dispose();
    panel.dispose();
    parent.clear();
    footer.dispose();
    transcript.stop();
    // Pi opens the target file before shutting down the outgoing session.
    // When both are the same file (e.g. switching back to the current session),
    // appending here would land behind the incoming session's snapshot and
    // count twice when the incoming session starts.
    const replacingSameFile = sameSessionFile(
      ctx.sessionManager.getSessionFile(),
      event.targetSessionFile,
    );
    if (replacingSameFile) {
      usage.stop();
      await host.stop({ muteUsage: true });
    } else {
      usage.resume();
      await host.stop({
        beforeClose: (agents) => {
          usage.sync(agents);
          usage.stop();
        },
      });
      usage.stop();
    }
  });
}
