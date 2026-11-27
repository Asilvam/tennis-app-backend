import { Module } from '@nestjs/common';
import { RegisterService } from './register.service';
import { RegisterController } from './register.controller';
import { MongooseModule } from '@nestjs/mongoose';
import { Register, RegisterSchema } from './entities/register.entity';
// import { EmailModule } from '../email/email.module';
import { CloudinaryModule } from '../cloudinary/cloudinary.module';
import { EmailService } from '../email/email.service';
import { PlayerCategoryPointsModule } from '../player-category-points/player-category-points.module';
import { PasswordRecoveryService } from './password-recovery.service';
import { MembershipBillingModule } from '../membership-billing/membership-billing.module';
import { ReservationBlockDispatcher } from './reservation-block-dispatcher';

@Module({
  imports: [
    MembershipBillingModule,
    MongooseModule.forFeature([{ name: Register.name, schema: RegisterSchema }]),
    // EmailModule,
    CloudinaryModule,
    PlayerCategoryPointsModule, // ✅ NUEVO: Importar para usar PlayerCategoryPointsService
  ],
  controllers: [RegisterController],
  providers: [RegisterService, EmailService, PasswordRecoveryService, ReservationBlockDispatcher],
  exports: [RegisterService, MongooseModule, ReservationBlockDispatcher],
})
export class RegisterModule {}
