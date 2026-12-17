import { TournamentCheckoutDto } from './dto/tournament-checkout.dto';
import { TournamentPaymentService } from './tournament-payment.service';
import { ReportTransferDto } from './dto/report-transfer.dto';
import { CreateEnrollmentDto } from './dto/create-enrollment.dto';
import { TournamentEnrollmentService } from './tournament-enrollment.service';
import { TournamentPosterService } from './tournament-poster.service';
import { Body, Post, Req, UsePipes, ValidationPipe, Redirect, Controller, Get, Param, UseGuards, Header } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { TournamentsService } from './tournaments.service';

@Controller('tournaments')
export class TournamentsPublicController {
  constructor(private readonly tournaments: TournamentsService, private readonly posters: TournamentPosterService, private readonly enrollments: TournamentEnrollmentService, private readonly payments: TournamentPaymentService) {}

  @Post(':id/enrollments/external')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  @Header('Cache-Control', 'no-store')
  enroll(@Param('id') id: string, @Body() dto: CreateEnrollmentDto) {
    return this.enrollments.create(id, dto);
  }

  @Post(':id/enrollments/reconcile')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  @Header('Cache-Control', 'no-store')
  reconcile(@Param('id') id: string, @Body() dto: TournamentCheckoutDto) {
    return this.payments.reconcile(id, dto.publicReference);
  }

  @Post(':id/enrollments/checkout')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  @Header('Cache-Control', 'no-store')
  checkout(@Param('id') id: string, @Body() dto: TournamentCheckoutDto) {
    return this.payments.checkout(id, dto.publicReference);
  }

  @Post(':id/enrollments/report-transfer')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  @Header('Cache-Control', 'no-store')
  reportTransfer(@Param('id') id: string, @Body() dto: ReportTransferDto) {
    return this.payments.reportTransfer(id, dto.publicReference, dto.reference);
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  list() {
    return this.tournaments.visibleList(false);
  }

  @Get(':id/poster')
  @Header('Cache-Control', 'no-store')
  @Redirect()
  async poster(@Param('id') id: string) {
    return { url: await this.posters.url(id, false), statusCode: 302 };
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  detail(@Param('id') id: string) {
    return this.tournaments.visibleDetail(id, false);
  }
}

@Controller('tournaments/members')
@UseGuards(JwtAuthGuard)
export class TournamentsMembersController {
  constructor(private readonly tournaments: TournamentsService, private readonly posters: TournamentPosterService, private readonly enrollments: TournamentEnrollmentService, private readonly payments: TournamentPaymentService) {}

  @Post(':id/enrollments/reconcile')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  @Header('Cache-Control', 'no-store')
  reconcile(@Req() request: { user: { email: string } }, @Param('id') id: string, @Body() dto: TournamentCheckoutDto) {
    return this.payments.reconcile(id, dto.publicReference, request.user.email);
  }

  @Post(':id/enrollments/checkout')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  @Header('Cache-Control', 'no-store')
  checkout(@Req() request: { user: { email: string } }, @Param('id') id: string, @Body() dto: TournamentCheckoutDto) {
    return this.payments.checkout(id, dto.publicReference, request.user.email);
  }

  @Post(':id/enrollments/report-transfer')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  @Header('Cache-Control', 'private, no-store')
  reportTransfer(@Req() request: { user: { email: string } }, @Param('id') id: string, @Body() dto: ReportTransferDto) {
    return this.payments.reportTransfer(id, dto.publicReference, dto.reference, request.user.email);
  }

  @Get('enrollments/me')
  @Header('Cache-Control', 'private, no-store')
  mine(@Req() request: { user: { email: string } }) {
    return this.enrollments.mine(request.user.email);
  }

  @Get('profile')
  @Header('Cache-Control', 'private, no-store')
  profile(@Req() request: { user: { email: string } }) {
    return this.enrollments.memberProfile(request.user.email);
  }

  @Post(':id/enrollments')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  @Header('Cache-Control', 'private, no-store')
  enroll(@Req() request: { user: { email: string } }, @Param('id') id: string, @Body() dto: CreateEnrollmentDto) {
    return this.enrollments.create(id, dto, request.user.email);
  }

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list() {
    return this.tournaments.visibleList(true);
  }

  @Get(':id/poster')
  @Header('Cache-Control', 'private, no-store')
  @Redirect()
  async poster(@Param('id') id: string) {
    return { url: await this.posters.url(id, true), statusCode: 302 };
  }

  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  detail(@Param('id') id: string) {
    return this.tournaments.visibleDetail(id, true);
  }
}
