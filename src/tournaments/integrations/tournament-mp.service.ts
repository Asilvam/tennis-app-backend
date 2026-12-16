import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';

export interface TournamentProviderPayment {
  paymentId: string;
  reference: string;
  purpose: 'TOURNAMENT';
  amount: number;
  currency: 'CLP';
  status: string;
  collectorId: string;
  liveMode: boolean;
  preference: { id: string; collectorId: string; liveMode: boolean };
  approvedAt?: string;
  updatedAt?: string;
  refundedAmount: number;
}

@Injectable()
export class TournamentMpService {
  constructor(private readonly config: ConfigService) {}

  private connection() {
    const base = this.config.get<string>('MP_API_URL');
    const key = this.config.get<string>('INTERNAL_API_KEY');
    if (!base || !key) throw new ServiceUnavailableException('Mercado Pago no configurado.');
    return { base: base.replace(/\/$/, ''), options: { headers: { 'x-api-key': key }, timeout: 30000 } };
  }

  async createPreference(reference: string, amount: number, expiresAt: Date) {
    const { base, options } = this.connection();
    const { data } = await axios.post<{ preferenceId: string; initPoint: string; collectorId: string; liveMode: boolean }>(
      base + '/tournament/create-preference',
      { purpose: 'TOURNAMENT', reference, amount, expiresAt: expiresAt.toISOString() }, options);
    return data;
  }

  async payment(paymentId: string) {
    const { base, options } = this.connection();
    const { data } = await axios.get<TournamentProviderPayment>(base + '/tournament/payments/' + encodeURIComponent(paymentId), options);
    return data;
  }

  async reconcile(reference: string) {
    const { base, options } = this.connection();
    const { data } = await axios.post<{ queued: number; status: string }>(base + '/tournament/reconcile', { reference }, options);
    return data;
  }
}
