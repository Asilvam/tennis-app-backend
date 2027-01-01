import { TournamentsModule } from './tournaments/tournaments.module';
import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { MembershipAccessGuard } from './membership-billing/membership-access.guard';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AuthModule } from './auth/auth.module';
import { CourtModule } from './court/court.module';
import { CourtReserveModule } from './court-reserve/court-reserve.module';
import { RegisterModule } from './register/register.module';
import { TurnModule } from './turn/turn.module';
import { DatabaseModule } from './database/database.module';
import { ConfigModule } from '@nestjs/config';
import { EmailModule } from './email/email.module';
import { InfoItemsModule } from './info-items/info-items.module';
import { CloudinaryModule } from './cloudinary/cloudinary.module';
import { MatchRankingModule } from './match-ranking/match-ranking.module';
import { BookingModule } from './booking/booking.module';
import { MpModule } from './mp/mp.module';
import { AuditLogModule } from './audit-log/audit-log.module';
import { PlayerCategoryPointsModule } from './player-category-points/player-category-points.module';
import { NewsCTQModule } from './news-ctq/news-ctq.module';
import { ScheduleModule } from '@nestjs/schedule';
import { MembershipBillingModule } from './membership-billing/membership-billing.module';
import { AdminDirectoryModule } from './admin-directory/admin-directory.module';
import { HomeCarouselModule } from './home-carousel/home-carousel.module';

@Module({
  imports: [
    AuthModule,
    CourtModule,
    CourtReserveModule,
    RegisterModule,
    TurnModule,
    DatabaseModule,
    ConfigModule.forRoot({
      isGlobal: true, // Makes ConfigModule available globally
    }),
    EmailModule,
    InfoItemsModule,
    CloudinaryModule,
    MatchRankingModule,
    BookingModule,
    MpModule,
    AuditLogModule,
    PlayerCategoryPointsModule,
    NewsCTQModule,
    ScheduleModule.forRoot(),
    MembershipBillingModule,
    AdminDirectoryModule,
    TournamentsModule,
    HomeCarouselModule,
  ],
  controllers: [AppController],
  providers: [AppService, { provide: APP_GUARD, useExisting: MembershipAccessGuard }],
})
export class AppModule {}
