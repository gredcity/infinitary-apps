import type { Card, CardMessage, CardThread } from "@shared/cards";
import type { TaskBoard, TaskView } from "@shared/tasks";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome } from "./freshHome";
import { inShown, stageAtRest } from "./stack";
import { openWindow } from "./window";

/**
 * A crewmate's card never shrinks through a reply's round (INF-7551, the
 * captain: "after the agent is done working, the working row hides again,
 * and it shrinks the height. this causes the card to thrash up and down").
 * The waiting line, `working`, the answer and the turn's end take turns at
 * the thread's foot; each may grow the card, none gives height back, also
 * where the thread's scroll bar takes width as it comes and goes (#1055).
 */

const TITLE = "Ship the launch checklist as one page";
const ANSWER = "Yes: each step now names its owner on the same line.";

test("a crewmate card's height never goes down from the waiting line to working to the answer to the turn's end", async () => {
  const home = await seededHome({ title: TITLE });
  const bridge = fakeBridge(home);
  bridge.answer("inf:cards:seen-update", { ok: true });
  const [card] = home["inf:cards:list"] as Card[];
  const taskId = card?.taskId;
  if (!card || !taskId) throw new Error("The seeded home lists no crewmate card");
  // The board the core pushes as the task's turn moves: its posture is what
  // the waiting line reads, its activity what `working` reads.
  let board = home["inf:tasks:board"] as TaskBoard;
  const moveTask = (activity: "running" | "idle", posture: TaskView["workPosture"]) => {
    board = {
      ...board,
      seq: board.seq + 1,
      tasks: board.tasks.map((task) =>
        task.id === taskId ? { ...task, activity, workPosture: posture } : task,
      ),
    };
    bridge.push("inf:tasks", board);
    const row = board.tasks.find((task) => task.id === taskId);
    bridge.push("inf:event", {
      type: "task_changed",
      taskId,
      key: row?.key ?? "",
      kind: "work",
      status: "active",
      from: "active",
      activity,
      workPosture: posture,
      closedReason: null,
      seq: board.seq,
    });
  };
  const seeded = home["inf:cards:thread"];
  const messages: CardMessage[] = [
    ...((typeof seeded === "function" ? await seeded(card.id) : seeded) as CardThread).messages,
  ];
  const thread = (): CardThread => ({ cardId: card.id, messages: [...messages] });
  const say = (who: CardMessage["who"], text: string) =>
    messages.push({
      id: Math.max(0, ...messages.map((message) => message.id)) + 1,
      cardId: card.id,
      who,
      text,
      at: Date.now(),
    });
  // The core keeps the reply and holds the card for the crewmate's answer.
  bridge.answer("inf:cards:reply", (_cardId, reply) => {
    say("captain", typeof reply === "string" ? reply : (reply.text ?? ""));
    setTimeout(() => {
      bridge.push("inf:cards", [{ ...card, awaiting: "answer", sentBackAt: Date.now() }]);
      moveTask("idle", { state: "idle", reason: "guidance" });
    });
    return thread();
  });
  await page.viewport(1280, 800);
  // The list's scroll bar takes room, as on a Mac set to always show scroll
  // bars or with a mouse attached, even where this browser floats its own.
  const bar = document.createElement("style");
  bar.textContent = "[data-thread-messages]::-webkit-scrollbar { width: 15px; }";
  document.head.append(bar);
  await openWindow(bridge);
  await expect.element(page.getByRole("region", { name: TITLE, exact: true })).toBeVisible();

  const field = inShown("[data-card-reply] textarea");
  await userEvent.click(field);
  await userEvent.fill(field, "can the owners sit beside each step?");
  await userEvent.click(page.getByRole("button", { name: "Chat", exact: true }));
  const list = () => inShown("[data-card-thread] [data-thread-messages]");
  await expect.poll(() => list().querySelector("[data-thread-waiting]")).not.toBeNull();
  // Reading, not typing: the field's focus is no part of what moves the card.
  (document.activeElement as HTMLElement | null)?.blur();

  const heights: { at: string; height: number }[] = [];
  const read = async (at: string) => {
    await stageAtRest();
    heights.push({ at, height: inShown("[data-card-surface]").getBoundingClientRect().height });
  };
  await read("waiting line");

  moveTask("running", { state: "active", reason: "turn" });
  await expect.poll(() => list().querySelector("[data-thread-working]")).not.toBeNull();
  await read("working");

  say("crewmate", ANSWER);
  bridge.push("inf:cards:thread", thread());
  bridge.push("inf:cards", [card]);
  await expect
    .poll(() => list().querySelectorAll('[data-thread-message="crewmate"]').length)
    .toBe(2);
  await read("answer");

  moveTask("idle", { state: "idle", reason: "captain" });
  await expect.poll(() => list().querySelector("[data-thread-working]")).toBeNull();
  await read("turn's end");

  const shrank = heights.filter(
    (reading, at) => at > 0 && reading.height < (heights[at - 1]?.height ?? 0) - 0.5,
  );
  expect(shrank, JSON.stringify(heights)).toEqual([]);
  expect([...new Set(bridge.unanswered)]).toEqual([]);
});
