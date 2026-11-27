import { Injectable } from '@nestjs/common';

// The register module does not depend on court reservations.
@Injectable()
export class ReservationBlockDispatcher {
  private listener?: (email: string) => Promise<void>;

  connect(listener: (email: string) => Promise<void>) {
    this.listener = listener;
  }

  async paymentBlocked(email: string) {
    await this.listener?.(email);
  }
}
