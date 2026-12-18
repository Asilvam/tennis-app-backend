import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Register, RegisterSchema } from '../register/entities/register.entity';
import { NewsCTQService } from './news-ctq.service';
import { NewsCTQController } from './news-ctq.controller';
import { NewsCTQ, NewsCTQSchema } from './entities/news-ctq.entity';
import { NewsPublication, NewsPublicationSchema } from './entities/news-publication.entity';
import { NewsPublicationAdminGuard } from './news-publication-admin.guard';
import { NewsPublicationController } from './news-publication.controller';
import { NewsPublicationService } from './news-publication.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: NewsCTQ.name, schema: NewsCTQSchema },
      { name: NewsPublication.name, schema: NewsPublicationSchema },
      { name: Register.name, schema: RegisterSchema.clone().set('autoCreate', false).set('autoIndex', false) },
    ]),
  ],
  controllers: [NewsCTQController, NewsPublicationController],
  providers: [NewsCTQService, NewsPublicationService, NewsPublicationAdminGuard],
  exports: [NewsCTQService],
})
export class NewsCTQModule {}
