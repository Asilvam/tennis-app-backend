import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { CloudinaryModule } from '../cloudinary/cloudinary.module';
import { RegisterModule } from '../register/register.module';
import { HomeCarouselController } from './home-carousel.controller';
import { HOME_CAROUSEL, HomeCarouselSchema, HomeCarouselService } from './home-carousel.service';
import { HOME_CAROUSEL_REACTION, HomeCarouselReactionSchema } from './home-carousel.reactions';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: HOME_CAROUSEL, schema: HomeCarouselSchema },
      { name: HOME_CAROUSEL_REACTION, schema: HomeCarouselReactionSchema },
    ]),
    CloudinaryModule,
    RegisterModule,
  ],
  controllers: [HomeCarouselController],
  providers: [HomeCarouselService],
})
export class HomeCarouselModule {}
