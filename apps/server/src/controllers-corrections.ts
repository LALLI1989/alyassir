/**
 * The manager's corrections (owner decision 05/12/2026): manager only, never a supervisor, whatever
 * powers they were given. Every correction carries a written reason.
 */
import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post } from "@nestjs/common";
import {
  claimCorrectionSchema,
  deleteCorrectionSchema,
  expenseCorrectionSchema,
  instalmentsCorrectionSchema,
  insurerPaymentCorrectionSchema,
  paymentCorrectionSchema,
  policyCorrectionSchema,
  transferCorrectionSchema,
  vehicleOwnerCorrectionSchema,
  withdrawalCorrectionSchema,
} from "@alyassir/shared";
import { ManagerOnly } from "./common/access";
import { Ctx, CurrentUser, type AuthUser, type RequestContext } from "./common/context";
import { ApiException } from "./common/errors";
import { parse } from "./common/zod";
import { CorrectionsService, type MoneyKind } from "./corrections/corrections.service";

const uuid = new ParseUUIDPipe({ exceptionFactory: () => new ApiException("NOT_FOUND") });
const MONEY_KINDS: MoneyKind[] = ["transfer", "insurer_payment", "withdrawal"];

@Controller("corrections")
class CorrectionsController {
  constructor(@Inject(CorrectionsService) private readonly corrections: CorrectionsService) {}

  @ManagerOnly()
  @Post("policies/:id")
  @HttpCode(200)
  policy(@Param("id", uuid) id: string, @Body() body: unknown, @Ctx() ctx: RequestContext, @CurrentUser() user: AuthUser) {
    return this.corrections.policy(ctx, user, id, parse(policyCorrectionSchema, body));
  }

  @ManagerOnly()
  @Post("instalments")
  @HttpCode(200)
  instalments(@Body() body: unknown, @Ctx() ctx: RequestContext, @CurrentUser() user: AuthUser) {
    return this.corrections.instalments(ctx, user, parse(instalmentsCorrectionSchema, body));
  }

  @ManagerOnly()
  @Post("payments/:id")
  @HttpCode(200)
  payment(@Param("id", uuid) id: string, @Body() body: unknown, @Ctx() ctx: RequestContext, @CurrentUser() user: AuthUser) {
    return this.corrections.payment(ctx, user, id, parse(paymentCorrectionSchema, body));
  }

  @ManagerOnly()
  @Post("payments/:id/delete")
  @HttpCode(200)
  deletePayment(@Param("id", uuid) id: string, @Body() body: unknown, @Ctx() ctx: RequestContext, @CurrentUser() user: AuthUser) {
    return this.corrections.deletePayment(ctx, user, id, parse(deleteCorrectionSchema, body));
  }

  @ManagerOnly()
  @Post("expenses/:id")
  @HttpCode(200)
  expense(@Param("id", uuid) id: string, @Body() body: unknown, @Ctx() ctx: RequestContext, @CurrentUser() user: AuthUser) {
    return this.corrections.expense(ctx, user, id, parse(expenseCorrectionSchema, body));
  }

  @ManagerOnly()
  @Post("expenses/:id/delete")
  @HttpCode(200)
  deleteExpense(@Param("id", uuid) id: string, @Body() body: unknown, @Ctx() ctx: RequestContext, @CurrentUser() user: AuthUser) {
    return this.corrections.deleteExpense(ctx, user, id, parse(deleteCorrectionSchema, body));
  }

  /** A transfer, a payment to an insurer or a withdrawal as it stands (to fill the form). */
  @ManagerOnly()
  @Get("money/:kind/:id")
  moneyRecord(@Param("kind") kind: string, @Param("id", uuid) id: string) {
    if (!MONEY_KINDS.includes(kind as MoneyKind)) throw new ApiException("NOT_FOUND");
    return this.corrections.moneyRecord(kind as MoneyKind, id);
  }

  @ManagerOnly()
  @Post("transfers/:id")
  @HttpCode(200)
  transfer(@Param("id", uuid) id: string, @Body() body: unknown, @Ctx() ctx: RequestContext, @CurrentUser() user: AuthUser) {
    return this.corrections.transfer(ctx, user, id, parse(transferCorrectionSchema, body));
  }

  @ManagerOnly()
  @Post("insurer-payments/:id")
  @HttpCode(200)
  insurerPayment(@Param("id", uuid) id: string, @Body() body: unknown, @Ctx() ctx: RequestContext, @CurrentUser() user: AuthUser) {
    return this.corrections.insurerPayment(ctx, user, id, parse(insurerPaymentCorrectionSchema, body));
  }

  @ManagerOnly()
  @Post("withdrawals/:id")
  @HttpCode(200)
  withdrawal(@Param("id", uuid) id: string, @Body() body: unknown, @Ctx() ctx: RequestContext, @CurrentUser() user: AuthUser) {
    return this.corrections.withdrawal(ctx, user, id, parse(withdrawalCorrectionSchema, body));
  }

  @ManagerOnly()
  @Post("claims/:id")
  @HttpCode(200)
  claim(@Param("id", uuid) id: string, @Body() body: unknown, @Ctx() ctx: RequestContext, @CurrentUser() user: AuthUser) {
    return this.corrections.claim(ctx, user, id, parse(claimCorrectionSchema, body));
  }

  @ManagerOnly()
  @Post("vehicles/:id/owner")
  @HttpCode(200)
  vehicleOwner(@Param("id", uuid) id: string, @Body() body: unknown, @Ctx() ctx: RequestContext, @CurrentUser() user: AuthUser) {
    return this.corrections.vehicleOwner(ctx, user, id, parse(vehicleOwnerCorrectionSchema, body));
  }
}

export const CORRECTIONS_CONTROLLERS = [CorrectionsController];
