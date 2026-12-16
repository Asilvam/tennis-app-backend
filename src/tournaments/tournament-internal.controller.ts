import { Body, Controller, Header, Post, UseGuards, UsePipes, ValidationPipe } from '@nestjs/common';
import { Matches } from 'class-validator';
import { InternalApiKeyGuard } from '../auth/guards/internal-api-key.guard';
import { TournamentPaymentService } from './tournament-payment.service';

class TournamentPaymentCallbackDto {
  @Matches(/^\d{1,32}$/) paymentId: string;
}

@Controller('tournaments/internal')
@UseGuards(InternalApiKeyGuard)
@UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
export class TournamentInternalController {
  constructor(private readonly payments: TournamentPaymentService) {}

  @Post('mercado-pago')
  @Header('Cache-Control', 'no-store')
  receive(@Body() dto: TournamentPaymentCallbackDto) {
    return this.payments.receiveProviderPayment(dto.paymentId);
  }
}
