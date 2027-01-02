import { randomUUID } from "node:crypto";
import { Inject, Injectable, SetMetadata, type CallHandler, type ExecutionContext, type NestInterceptor } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { FastifyRequest } from "fastify";
import { from, lastValueFrom, type Observable } from "rxjs";
import type { PendingTaskDto } from "@alyassir/shared";
import { ApiException } from "./errors";

const LONG_TASK = "alyassir:long-task";
/** "report": the same report asked twice is computed once. The others: a second one is refused until the end. */
export type LongTaskKind = "backup" | "restore" | "usb" | "sms" | "report";
/** A route that can last longer than a computer waits for an answer (30 seconds). */
export const LongTask = (kind: LongTaskKind) => SetMetadata(LONG_TASK, kind);

interface Task {
  id: string;
  key: string;
  work: Promise<unknown>;
  done: boolean;
  /** A computer knows the id and will come back for the result. */
  told: boolean;
}

/** A result nobody came back for is forgotten after this time. */
const KEEP_MS = 10 * 60_000;

/**
 * Long operations (owner decision 01/01/2027): the server goes on with its work whatever the computer that
 * asked does. Short ones answer as usual; the others answer { pendingTask }, and the computer asks
 * GET /api/tasks/:id until the result, or the error, is there.
 */
@Injectable()
export class LongTasks {
  /** How long one request waits; well under the 30 seconds of the desktop app. */
  answerWithinMs = 15_000;
  private readonly tasks = new Map<string, Task>();

  run(key: string, join: boolean, start: () => Promise<unknown>): Promise<unknown> {
    const running = [...this.tasks.values()].find((t) => t.key === key && !t.done);
    if (running && !join) return Promise.reject(new ApiException("BACKUP_BUSY"));
    return this.answer(running ?? this.begin(key, start));
  }

  /** The id cannot be guessed: it is the key of the result (a restore may have replaced the session itself). */
  wait(id: string): Promise<unknown> {
    const task = this.tasks.get(id);
    return task ? this.answer(task) : Promise.reject(new ApiException("TASK_UNKNOWN"));
  }

  private begin(key: string, start: () => Promise<unknown>): Task {
    const task: Task = { id: randomUUID(), key, work: start(), done: false, told: false };
    this.tasks.set(task.id, task);
    const end = () => {
      task.done = true;
      if (task.told) setTimeout(() => this.tasks.delete(task.id), KEEP_MS).unref();
      else this.tasks.delete(task.id);
    };
    task.work.then(end, end);
    return task;
  }

  private async answer(task: Task): Promise<unknown> {
    let timer: NodeJS.Timeout | undefined;
    const late = Symbol("late");
    const limit = new Promise<typeof late>((resolve) => {
      timer = setTimeout(() => resolve(late), this.answerWithinMs);
    });
    try {
      const first = await Promise.race([task.work, limit]);
      if (first !== late) return first;
      task.told = true;
      return { pendingTask: task.id } satisfies PendingTaskDto;
    } finally {
      clearTimeout(timer);
    }
  }
}

@Injectable()
export class LongTaskInterceptor implements NestInterceptor {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(LongTasks) private readonly tasks: LongTasks,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const kind = this.reflector.get<LongTaskKind | undefined>(LONG_TASK, context.getHandler());
    if (!kind) return next.handle();
    const req = context.switchToHttp().getRequest<FastifyRequest>();
    const key = kind === "report" ? `report ${req.auth?.id ?? ""} ${req.url} ${JSON.stringify(req.body ?? null)}` : kind;
    return from(this.tasks.run(key, kind === "report", () => lastValueFrom(next.handle())));
  }
}
