import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, isObjectIdOrHexString } from 'mongoose';
import { CloudinaryService } from '../cloudinary/cloudinary.service';
import { Tournament } from './entities/tournament.entity';
import { TournamentsService } from './tournaments.service';

@Injectable()
export class TournamentPosterService {
  private readonly logger = new Logger(TournamentPosterService.name);
  constructor(
    @InjectModel(Tournament.name) private readonly tournaments: Model<Tournament>,
    private readonly cloudinary: CloudinaryService,
    private readonly access: TournamentsService,
  ) {}

  async upload(email: string, id: string, file: Express.Multer.File) {
    await this.access.detail(email, id);
    if (!file?.buffer?.length || !['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype))
      throw new BadRequestException('Selecciona una imagen JPG, PNG o WebP.');
    const current = await this.tournaments.findById(id).exec();
    if (!current) throw new NotFoundException('Campeonato no encontrado.');
    const previous = current.posterPublicId;
    const image = await this.cloudinary.uploadProtectedImage(file.buffer);
    current.posterPublicId = image.publicId;
    current.posterFormat = image.format;
    try {
      await current.save();
    } catch (error) {
      await this.cleanup(image.publicId);
      if (error?.name === 'VersionError') throw new ConflictException('El campeonato cambió. Intenta nuevamente.');
      throw error;
    }
    if (previous) await this.cleanup(previous);
    return { hasPoster: true };
  }

  async url(id: string, member: boolean) {
    if (!isObjectIdOrHexString(id)) throw new NotFoundException('Afiche no encontrado.');
    const current = await this.tournaments.findOne({
      _id: id, published: true, visibility: { $in: member ? ['PUBLIC', 'MEMBERS'] : ['PUBLIC'] },
    }).select('posterPublicId posterFormat').lean().exec();
    if (!current?.posterPublicId || !current.posterFormat) throw new NotFoundException('Afiche no encontrado.');
    return this.cloudinary.protectedImageUrl(current.posterPublicId, current.posterFormat);
  }

  private async cleanup(publicId: string) {
    try {
      await this.cloudinary.deleteProtectedImage(publicId);
    } catch {
      this.logger.warn('No fue posible eliminar un afiche reemplazado.');
    }
  }
}
