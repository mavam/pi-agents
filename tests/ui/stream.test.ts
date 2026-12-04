import { describe, expect, test } from "bun:test";
import { stripVTControlCharacters } from "node:util";
import type { Component } from "@earendil-works/pi-tui";
import type { MessageInfo } from "../../src/agents/types.js";
import { plainStyle } from "../../src/ui/messages.js";
import {
  messageStream,
  openMessageStream,
  streamRow,
} from "../../src/ui/stream.js";

const alpha = { id: "1", name: "alpha" };
const beta = { id: "2", name: "beta" };
const gamma = { id: "3", name: "gamma" };
// Today, since rows show only the time of today's messages.
const today = new Date();
const at = new Date(
  today.getFullYear(),
  today.getMonth(),
  today.getDate(),
  12,
  48,
  30,
).getTime();

function message(
  id: string,
  from: typeof alpha,
  to: typeof alpha,
  text: string,
  offset: number,
): MessageInfo {
  return { id, from, to, text, sentAt: at + offset, status: "delivered" };
}

const messages = [
  message("1", alpha, gamma, "Offer two picnic activities", 0),
  message("2", beta, alpha, "Reserve the central lawn", 1_000),
  message("3", gamma, beta, "Serve wraps and fruit", 2_000),
];

describe("/messages", () => {
  test("a stream is newest first, filtered by text and names", () => {
    const ids = (query?: string) =>
      messageStream(messages, query).map((each) => each.id);
    expect(ids()).toEqual(["3", "2", "1"]);
    // Everything to or from an agent, by name, ignoring case.
    expect(ids("ALPHA")).toEqual(["2", "1"]);
    expect(ids("wraps")).toEqual(["3"]);
    expect(ids("beta → alpha")).toEqual(["2"]);
  });

  test("a message is one line, its text right after the names", () => {
    const long = message("4", alpha, beta, "one two three\nfour five", 0);
    const row = stripVTControlCharacters(streamRow(long, 30, plainStyle));
    expect(row).toBe("12:48:30 alpha → beta one two…");
  });

  test("filter accepts Kitty and modifyOtherKeys text and Shift+Backspace", async () => {
    let view: Component | undefined;
    let close: (() => void) | undefined;
    const pending = openMessageStream(
      {
        ui: {
          custom: (factory: (...args: unknown[]) => Component) =>
            new Promise<void>((resolve) => {
              close = resolve;
              view = factory(
                { terminal: { rows: 24 }, requestRender() {} },
                {
                  fg: (_name: string, text: string) => text,
                  bold: (text: string) => text,
                },
                undefined,
                resolve,
              );
            }),
        },
      } as never,
      {
        messages: () => messages,
        emptyText: "No messages.",
        attach() {},
        next: { label: "agents", open() {} },
        previous: { label: "agents", open() {} },
        live: () => false,
      },
    );
    const header = () =>
      stripVTControlCharacters(view?.render(60)[0] ?? "").trim();
    // Kitty CSI-u 'W', xterm modifyOtherKeys 'R', raw 'a', Kitty Shift+Backspace.
    view?.handleInput?.("\x1b[87;2u");
    view?.handleInput?.("\x1b[27;2;82~");
    view?.handleInput?.("a");
    expect(header()).toContain("Messages (1) · WRa▌");
    view?.handleInput?.("\x1b[127;2u");
    expect(header()).toContain("Messages (1) · WR▌");
    close?.();
    await pending;
  });
});
