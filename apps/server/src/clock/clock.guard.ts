import { Inject, Injectable, SetMetadata, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { FastifyRequest } from "fastify";
import type { RouteAccess } from "@alyassir/shared";
import { ACCESS_KEY } from "../common/access";
import { ApiException } from "../common/errors";
import { ClockService } from "./clock.service";

const CLOCK_ALLOWED = "alyassir:clock-allowed";
/** Routes that change nothing dated (sign-in, reports, previews) or that end the doubt. */
export const AllowedWhenClockDoubtful = () => SetMetadata(CLOCK_ALLOWED, true);

/**
 * Runs after the access guard. While the server's clock is doubtful everyone can read, but nothing
 * new is recorded with a date that may be wrong (owner decision 28/12/2026).
 */
@Injectable()
export class ClockGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(ClockService) private readonly clock: ClockService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const access = this.reflector.get<RouteAccess | undefined>(ACCESS_KEY, context.getHandler());
    if (access?.kind === "public") return true;
    if (context.switchToHttp().getRequest<FastifyRequest>().method === "GET") return true;
    if (this.reflector.getAllAndOverride<boolean>(CLOCK_ALLOWED, [context.getHandler(), context.getClass()])) return true;
    if (await this.clock.doubtful()) throw new ApiException("CLOCK_DOUBTFUL");
    return true;
  }
}
