import { CreateEnrollmentDto } from './dto/create-enrollment.dto';
import { TournamentEnrollmentService } from './tournament-enrollment.service';
import { TournamentPosterService } from './tournament-poster.service';
import { Body, Post, Req, UsePipes, ValidationPipe, Redirect, Controller, Get, Param, UseGuards, Header } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { TournamentsService } from './tournaments.service';

@Controller('tournaments')
export class TournamentsPublicController {
  constructor(private readonly tournaments: TournamentsService, private readonly posters: TournamentPosterService, private readonly enrollments: TournamentEnrollmentService) {}

  @Post(':id/enrollments/external')
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  @Header('Cache-Control', 'no-store')
  enroll(@Param('id') id: string, @Body() dto: CreateEnrollmentDto) {
    return this.enrollments.create(id, dto);
  }

  @Get()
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
  detail(@Param('id') id: string) {
    return this.tournaments.visibleDetail(id, false);
  }
}

@Controller('tournaments/members')
@UseGuards(JwtAuthGuard)
export class TournamentsMembersController {
  constructor(private readonly tournaments: TournamentsService, private readonly posters: TournamentPosterService, private readonly enrollments: TournamentEnrollmentService) {}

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
