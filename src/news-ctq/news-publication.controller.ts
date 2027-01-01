import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { NewsPublicationDto, NewsPublicationListQueryDto, NewsTickerQueryDto } from './dto/news-publication.dto';
import { NewsPublicationAdminGuard } from './news-publication-admin.guard';
import { NewsPublicationService } from './news-publication.service';

@Controller('news-ctq')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
export class NewsPublicationController {
  constructor(private readonly publications: NewsPublicationService) {}

  @Get('ticker')
  @Header('Cache-Control', 'no-store')
  ticker(@Query() query: NewsTickerQueryDto) {
    return this.publications.ticker(query.limit);
  }

  @Get('admin')
  @UseGuards(JwtAuthGuard, NewsPublicationAdminGuard)
  @Header('Cache-Control', 'no-store')
  list(@Query() query: NewsPublicationListQueryDto) {
    return this.publications.list(query.page, query.limit);
  }

  @Post('admin')
  @UseGuards(JwtAuthGuard, NewsPublicationAdminGuard)
  create(@Body() input: NewsPublicationDto) {
    return this.publications.create(input);
  }

  @Patch('admin/:id')
  @UseGuards(JwtAuthGuard, NewsPublicationAdminGuard)
  update(@Param('id') id: string, @Body() input: NewsPublicationDto) {
    return this.publications.update(id, input);
  }
}
