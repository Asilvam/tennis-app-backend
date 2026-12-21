import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { CloudinaryModule } from '../cloudinary/cloudinary.module';
import { HomeCarouselController } from './home-carousel.controller';
import { HOME_CAROUSEL, HomeCarouselSchema, HomeCarouselService } from './home-carousel.service';

@Module({
  imports: [MongooseModule.forFeature([{ name: HOME_CAROUSEL, schema: HomeCarouselSchema }]), CloudinaryModule],
  controllers: [HomeCarouselController],
  providers: [HomeCarouselService],
})
export class HomeCarouselModule {}
