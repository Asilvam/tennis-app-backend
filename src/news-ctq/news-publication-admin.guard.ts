import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Register } from '../register/entities/register.entity';

@Injectable()
export class NewsPublicationAdminGuard implements CanActivate {
  constructor(@InjectModel(Register.name) private readonly members: Model<Register>) {}

  async canActivate(context: ExecutionContext) {
    const email: unknown = context.switchToHttp().getRequest<{ user?: { email?: unknown } }>().user?.email;
    const actor =
      typeof email === 'string' && email.trim()
        ? await this.members.findOne({ email: email.trim().toLowerCase() }).select('role statePlayer').lean().exec()
        : null;
    if (actor?.statePlayer !== true || actor.role !== 'admin')
      throw new ForbiddenException('Se requiere un administrador activo.');
    return true;
  }
}
