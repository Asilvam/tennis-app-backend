import { Body, Controller, Delete, Get, Header, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Query, UploadedFiles, UseGuards, UseInterceptors, UsePipes, ValidationPipe } from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { AdminGuard } from '../auth/guards/admin.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { parseCarouselBatch, SaveCarouselDto } from './home-carousel.dto';
import { carouselFileLimit, carouselUploadLimit } from './home-carousel.policy';
import { HomeCarouselService } from './home-carousel.service';

@Controller('home-carousel')
@UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }))
export class HomeCarouselController {
  constructor(private readonly carousel: HomeCarouselService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  active() {
    return this.carousel.active();
  }

  @Get('admin')
  @UseGuards(JwtAuthGuard, AdminGuard)
  @Header('Cache-Control', 'no-store')
  list() {
    return this.carousel.list();
  }

  @Post('admin/photos')
  @UseGuards(JwtAuthGuard, AdminGuard)
  // The parser raises its limit event at equality; the service enforces the inclusive limit.
  @UseInterceptors(FilesInterceptor('photos', carouselUploadLimit, { limits: { fileSize: carouselFileLimit + 1, fields: 1, fieldSize: 8192 } }))
  upload(@UploadedFiles() photos: Express.Multer.File[], @Query('revision', ParseIntPipe) revision: number,
    @Body('details') details: string) {
    return this.carousel.upload(photos, revision, parseCarouselBatch(details));
  }

  @Patch('admin')
  @UseGuards(JwtAuthGuard, AdminGuard)
  save(@Body() input: SaveCarouselDto) {
    return this.carousel.save(input);
  }

  @Delete('admin/photos/:id')
  @UseGuards(JwtAuthGuard, AdminGuard)
  remove(@Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @Query('revision', ParseIntPipe) revision: number) {
    return this.carousel.remove(id, revision);
  }
}
