import { TournamentPosterService } from './tournament-poster.service';
import { Redirect, Controller, Get, Param, UseGuards, Header } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { TournamentsService } from './tournaments.service';

@Controller('tournaments')
export class TournamentsPublicController {
  constructor(private readonly tournaments: TournamentsService, private readonly posters: TournamentPosterService) {}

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
  constructor(private readonly tournaments: TournamentsService, private readonly posters: TournamentPosterService) {}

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
