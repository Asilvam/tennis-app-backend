import { SaveSportStateDto } from './dto/save-sport-state.dto';
import { TournamentCheckoutDto } from './dto/tournament-checkout.dto';
import { CreateEnrollmentDto } from './dto/create-enrollment.dto';
import { TournamentPaymentService } from './tournament-payment.service';
import { ConfirmTransferDto } from './dto/confirm-transfer.dto';
import { TournamentEnrollmentService } from './tournament-enrollment.service';
import { ArrayMaxSize, IsArray, IsIn, IsInt, IsString, Matches, MaxLength, Min } from 'class-validator';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { TournamentPosterService } from './tournament-poster.service';
import { Header, UploadedFile, UseInterceptors, Body, Controller, Delete, Get, Param, Patch, Post, Put, Req, UseGuards, UsePipes, ValidationPipe } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AdminGuard } from '../auth/guards/admin.guard';
import { CreateTournamentDto } from './dto/create-tournament.dto';
import { TournamentsService } from './tournaments.service';

class ChangeTournamentCategoryDto {
  @IsString() @MaxLength(100) category: string;
}

class SaveProgrammingDraftsDto {
  @IsInt() @Min(0) revision: number;
  @IsArray() @ArrayMaxSize(128) plans: unknown[];
}

class ChangeTournamentDatesDto {
  @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) startsAt: string;
  @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) endsAt: string;
  @IsString() @Matches(/^(?:\d{4}-\d{2}-\d{2})?$/) expectedStart: string;
  @IsString() @Matches(/^(?:\d{4}-\d{2}-\d{2})?$/) expectedEnd: string;
}

class RenameTournamentDto {
  @IsString() @Matches(/\S/) @MaxLength(160) title: string;
}

class EditEnrollmentPaymentDto {
  @IsIn(['PENDING', 'CONFIRMED']) status: 'PENDING' | 'CONFIRMED';
  @IsIn(['BANK_TRANSFER', 'MERCADO_PAGO']) method: 'BANK_TRANSFER' | 'MERCADO_PAGO';
}

class CancelEnrollmentDto {
  @IsString() @Matches(/\S/) @MaxLength(500) reason: string;
}

@Controller('tournaments/admin')
@UseGuards(JwtAuthGuard, AdminGuard)
@UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
export class TournamentsAdminController {
  constructor(private readonly tournaments: TournamentsService, private readonly posters: TournamentPosterService, private readonly enrollments: TournamentEnrollmentService, private readonly payments: TournamentPaymentService) {}

  @Post()
  create(@Req() request: { user: { email: string } }, @Body() dto: CreateTournamentDto) {
    return this.tournaments.create(request.user.email, dto);
  }

  @Get()
  list(@Req() request: { user: { email: string } }) {
    return this.tournaments.list(request.user.email);
  }

  @Post(':id/poster')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } }))
  poster(@Req() request: { user: { email: string } }, @Param('id') id: string, @UploadedFile() file: Express.Multer.File) {
    return this.posters.upload(request.user.email, id, file);
  }

  @Post(':id/enrollments/reconcile')
  @Header('Cache-Control', 'private, no-store')
  reconcile(@Req() request: { user: { email: string } }, @Param('id') id: string, @Body() dto: TournamentCheckoutDto) {
    return this.payments.reconcile(id, dto.publicReference, request.user.email, true);
  }

  @Get(':id/sport-state')
  @Header('Cache-Control', 'private, no-store')
  sportState(@Req() request: { user: { email: string } }, @Param('id') id: string) {
    return this.tournaments.sportState(request.user.email, id);
  }

  @Put(':id/sport-state')
  @Header('Cache-Control', 'private, no-store')
  saveSportState(@Req() request: { user: { email: string } }, @Param('id') id: string, @Body() dto: SaveSportStateDto) {
    return this.tournaments.saveSportState(request.user.email, id, dto);
  }

  @Get(':id/finances')
  @Header('Cache-Control', 'private, no-store')
  async finances(@Req() request: { user: { email: string } }, @Param('id') id: string) {
    await this.tournaments.detail(request.user.email, id);
    return this.payments.summary(request.user.email, id);
  }

  @Post(':id/enrollments')
  @Header('Cache-Control', 'private, no-store')
  createEnrollment(@Req() request: { user: { email: string } }, @Param('id') id: string, @Body() dto: CreateEnrollmentDto) {
    return this.enrollments.createForAdmin(request.user.email, id, dto);
  }

  @Get(':id/eligible-members')
  @Header('Cache-Control', 'private, no-store')
  eligibleMembers(@Req() request: { user: { email: string } }, @Param('id') id: string) {
    return this.enrollments.eligibleMembers(request.user.email, id);
  }

  @Get(':id/enrollments')
  @Header('Cache-Control', 'private, no-store')
  listEnrollments(@Req() request: { user: { email: string } }, @Param('id') id: string) {
    return this.enrollments.listForAdmin(request.user.email, id);
  }

  @Post(':id/enrollments/:enrollmentId/cancel')
  cancelEnrollment(@Req() request: { user: { email: string } }, @Param('id') id: string, @Param('enrollmentId') enrollmentId: string, @Body() dto: CancelEnrollmentDto) {
    return this.enrollments.cancel(request.user.email, id, enrollmentId, dto.reason);
  }

  @Patch(':id/enrollments/:enrollmentId/payment')
  editPayment(@Req() request: { user: { email: string } }, @Param('id') id: string, @Param('enrollmentId') enrollmentId: string, @Body() dto: EditEnrollmentPaymentDto) {
    return this.payments.editPayment(request.user.email, id, enrollmentId, dto.status, dto.method);
  }

  @Post(':id/enrollments/:enrollmentId/confirm-transfer')
  confirmTransfer(@Req() request: { user: { email: string } }, @Param('id') id: string, @Param('enrollmentId') enrollmentId: string, @Body() dto: ConfirmTransferDto) {
    return this.payments.confirmTransfer(request.user.email, id, enrollmentId, dto.reference, dto.amount);
  }

  @Post(':id/registration/close')
  closeRegistration(@Req() request: { user: { email: string } }, @Param('id') id: string) {
    return this.tournaments.closeRegistration(request.user.email, id);
  }

  @Get(':id/registration/finalized-roster')
  @Header('Cache-Control', 'private, no-store')
  finalizedParticipants(@Req() request: { user: { email: string } }, @Param('id') id: string) {
    return this.tournaments.finalizedParticipants(request.user.email, id);
  }

  @Post(':id/registration/finalize')
  finalizeParticipants(@Req() request: { user: { email: string } }, @Param('id') id: string) {
    return this.tournaments.finalizeParticipants(request.user.email, id);
  }

  @Post(':id/publish')
  publish(@Req() request: { user: { email: string } }, @Param('id') id: string) {
    return this.tournaments.publish(request.user.email, id);
  }

  @Delete(':id')
  removeDraft(@Req() request: { user: { email: string } }, @Param('id') id: string) {
    return this.tournaments.removeDraft(request.user.email, id);
  }

  @Patch(':id/category')
  changeCategory(@Req() request: { user: { email: string } }, @Param('id') id: string, @Body() dto: ChangeTournamentCategoryDto) {
    return this.tournaments.changeCategory(request.user.email, id, dto.category);
  }

  @Patch(':id/dates')
  changeDates(@Req() request: { user: { email: string } }, @Param('id') id: string, @Body() dto: ChangeTournamentDatesDto) {
    return this.tournaments.changeDates(request.user.email, id, dto);
  }

  @Patch(':id/title')
  rename(@Req() request: { user: { email: string } }, @Param('id') id: string, @Body() dto: RenameTournamentDto) {
    return this.tournaments.rename(request.user.email, id, dto.title);
  }

  @Put('programming-drafts')
  @Header('Cache-Control', 'private, no-store')
  saveProgrammingDrafts(@Req() request: { user: { email: string } }, @Body() dto: SaveProgrammingDraftsDto) {
    return this.tournaments.saveProgrammingDrafts(request.user.email, dto.revision, dto.plans);
  }

  @Put(':id')
  update(@Req() request: { user: { email: string } }, @Param('id') id: string, @Body() dto: CreateTournamentDto) {
    return this.tournaments.update(request.user.email, id, dto);
  }

  @Get('programming-drafts')
  @Header('Cache-Control', 'private, no-store')
  listProgrammingDrafts(@Req() request: { user: { email: string } }) {
    return this.tournaments.listProgrammingDrafts(request.user.email);
  }

  @Get(':id')
  detail(@Req() request: { user: { email: string } }, @Param('id') id: string) {
    return this.tournaments.detail(request.user.email, id);
  }
}
