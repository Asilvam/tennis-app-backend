import { Body, Controller, Get, Param, Post, Req, UseGuards, UsePipes, ValidationPipe } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AdminGuard } from '../auth/guards/admin.guard';
import { CreateTournamentDto } from './dto/create-tournament.dto';
import { TournamentsService } from './tournaments.service';

@Controller('tournaments/admin')
@UseGuards(JwtAuthGuard, AdminGuard)
@UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
export class TournamentsAdminController {
  constructor(private readonly tournaments: TournamentsService) {}

  @Post()
  create(@Req() request: { user: { email: string } }, @Body() dto: CreateTournamentDto) {
    return this.tournaments.create(request.user.email, dto);
  }

  @Get()
  list(@Req() request: { user: { email: string } }) {
    return this.tournaments.list(request.user.email);
  }

  @Get(':id')
  detail(@Req() request: { user: { email: string } }, @Param('id') id: string) {
    return this.tournaments.detail(request.user.email, id);
  }
}
