import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { SmsService } from "./sms.service";

/**
 * The SMS work inside the server (owner decision 08/12/2026), every minute: ask the phone what
 * became of the messages, then the daily reminders once their hour has come (SmsService.runAuto).
 */
@Injectable()
export class SmsJobs implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger("SmsJobs");
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(@Inject(SmsService) private readonly sms: SmsService) {}

  onApplicationBootstrap(): void {
    if (process.env.ALYASSIR_DISABLE_JOBS === "1") return;
    const tick = () => {
      if (this.running) return;
      this.running = true;
      (async () => {
        await this.sms.pollStates();
        await this.sms.checkCloudOffline();
        await this.sms.runAuto();
      })()
        .catch((e: unknown) => this.logger.error(e instanceof Error ? e.message : String(e)))
        .finally(() => (this.running = false));
    };
    setTimeout(tick, 20_000).unref();
    this.timer = setInterval(tick, 60_000);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }
}
