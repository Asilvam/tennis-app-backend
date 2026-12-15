import { Controller, Get, Param, UseGuards, Header } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { TournamentsService } from './tournaments.service';

@Controller('tournaments')
export class TournamentsPublicController {
  constructor(private readonly tournaments: TournamentsService) {}

  @Get()
  list() {
    return this.tournaments.visibleList(false);
  }

  @Get(':id')
  detail(@Param('id') id: string) {
    return this.tournaments.visibleDetail(id, false);
  }
}

@Controller('tournaments/members')
@UseGuards(JwtAuthGuard)
export class TournamentsMembersController {
  constructor(private readonly tournaments: TournamentsService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list() {
    return this.tournaments.visibleList(true);
  }

  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  detail(@Param('id') id: string) {
    return this.tournaments.visibleDetail(id, true);
  }
}
