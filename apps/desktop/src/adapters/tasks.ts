import type { PendingTaskDto } from "@alyassir/shared";
import { asClientError } from "./types";

/** A server that does not answer for a moment (the network, not the operation) is asked again this many times. */
const PATIENCE = 20;
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function isPending(answer: unknown): answer is PendingTaskDto {
  return typeof answer === "object" && answer !== null && typeof (answer as { pendingTask?: unknown }).pendingTask === "string";
}

/**
 * Long operations (owner decision 01/01/2027: backup, restore, USB copy, reports, SMS): the server may answer
 * that it is still at work. It is asked until the result, or the error, is there; each question waits on the
 * server for some seconds. The screens see one ordinary answer.
 */
export async function untilDone<T>(first: unknown, ask: (path: string) => Promise<unknown>, wait = pause): Promise<T> {
  let answer = first;
  let silent = 0;
  while (isPending(answer)) {
    try {
      answer = await ask(`/api/tasks/${answer.pendingTask}`);
      silent = 0;
    } catch (error) {
      if (asClientError(error).code !== "NETWORK" || ++silent > PATIENCE) throw error;
      await wait(3_000);
    }
  }
  return answer as T;
}
