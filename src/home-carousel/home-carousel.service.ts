import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'crypto';
import { ClientSession, Model, Schema } from 'mongoose';
import { CloudinaryService } from '../cloudinary/cloudinary.service';
import { Register } from '../register/entities/register.entity';
import { CarouselBatchDto, SaveCarouselDto } from './home-carousel.dto';
import {
  type CarouselDefaults,
  CarouselPhoto,
  carouselDefaults,
  carouselPhotoLimit,
  publicCarousel,
  updateCarouselPhotos,
  validateCarouselFiles,
  validateCarouselWindow,
} from './home-carousel.policy';
import {
  type CarouselReaction,
  type CarouselReactionRow,
  emptyReactionCounts,
  HOME_CAROUSEL_REACTION,
  type ReactionCounts,
} from './home-carousel.reactions';

export const HOME_CAROUSEL = 'HomeCarousel';
const carouselId = 'home';
interface CarouselConfig {
  _id: string;
  revision: number;
  photos: CarouselPhoto[];
  defaults?: CarouselDefaults;
  reactionVersion?: number;
}
const photoSchema = new Schema<CarouselPhoto>(
  {
    id: { type: String, required: true },
    url: { type: String, required: true },
    alt: { type: String, default: '' },
    assetId: { type: String, required: true },
    published: { type: Boolean, default: false },
    from: { type: String, default: null },
    until: { type: String, default: null },
  },
  { _id: false },
);
export const HomeCarouselSchema = new Schema<CarouselConfig>({
  _id: String,
  revision: { type: Number, default: 0 },
  photos: { type: [photoSchema], default: [] },
  defaults: { flag: { type: Boolean, default: true }, logo: { type: Boolean, default: true } },
  reactionVersion: Number,
});

function adminResponse(config: Pick<CarouselConfig, 'photos' | 'revision' | 'defaults'>) {
  return {
    revision: config.revision,
    defaults: carouselDefaults(config.defaults),
    photos: config.photos.map(({ id, url, alt, published, from, until }) => ({ id, url, alt, published, from, until })),
  };
}

@Injectable()
export class HomeCarouselService {
  constructor(
    @InjectModel(HOME_CAROUSEL) private readonly configs: Model<CarouselConfig>,
    private readonly cloudinary: CloudinaryService,
    @InjectModel(HOME_CAROUSEL_REACTION) private readonly reactions: Model<CarouselReactionRow>,
    @InjectModel(Register.name) private readonly members: Model<Register>,
  ) {}

  private async current(): Promise<CarouselConfig> {
    return (await this.configs.findById(carouselId).lean().exec()) ?? { _id: carouselId, photos: [], revision: 0 };
  }

  private ensureConfig() {
    return this.configs
      .findOneAndUpdate({ _id: carouselId }, { $setOnInsert: { photos: [], revision: 0 } }, { new: true, upsert: true })
      .lean()
      .exec();
  }

  async active(now = new Date()) {
    const { photos, defaults } = await this.current();
    return { ...publicCarousel(photos, now), defaults: carouselDefaults(defaults) };
  }

  async list() {
    return adminResponse(await this.current());
  }

  private async write(revision: number, photos: CarouselPhoto[], defaults?: CarouselDefaults, session?: ClientSession) {
    const updated = await this.configs
      .findOneAndUpdate(
        { _id: carouselId, revision },
        { $set: { photos, ...(defaults ? { defaults } : {}) }, $inc: { revision: 1 } },
        { new: true, runValidators: true, ...(session ? { session } : {}) },
      )
      .lean()
      .exec();
    if (!updated) throw new ConflictException('El carrusel cambio. Recarga el listado antes de continuar.');
    return updated;
  }

  private async memberId(email?: string) {
    const member =
      typeof email === 'string' && email.trim()
        ? await this.members
            .findOne({ email: email.trim().toLowerCase(), statePlayer: true })
            .select('_id')
            .lean()
            .exec()
        : null;
    if (!member) throw new UnauthorizedException();
    return String(member._id);
  }

  private async counts(ids: string[], session?: ClientSession) {
    const result: Record<string, ReactionCounts> = Object.fromEntries(ids.map((id) => [id, emptyReactionCounts()]));
    if (!ids.length) return result;
    const query = this.reactions.aggregate<{ _id: { photoId: string; reaction: CarouselReaction }; count: number }>([
      { $match: { photoId: { $in: ids } } },
      { $group: { _id: { photoId: '$photoId', reaction: '$reaction' }, count: { $sum: 1 } } },
    ]);
    if (session) query.session(session);
    for (const { _id, count } of await query.exec()) result[_id.photoId][_id.reaction] = count;
    return result;
  }

  async reactionStats(includeHidden = false, now = new Date()) {
    const { photos } = await this.current();
    const listed = includeHidden ? photos : publicCarousel(photos, now).photos;
    return this.counts(listed.map((photo) => photo.id));
  }

  async myReactions(email?: string, now = new Date()) {
    const userId = await this.memberId(email);
    const { photos } = await this.current();
    const ids = publicCarousel(photos, now).photos.map((photo) => photo.id);
    if (!ids.length) return {};
    const rows = await this.reactions
      .find({ photoId: { $in: ids }, userId })
      .select('photoId reaction -_id')
      .lean()
      .exec();
    return Object.fromEntries(rows.map((row) => [row.photoId, row.reaction]));
  }

  async react(email: string | undefined, photoId: string, reaction: CarouselReaction | null, now?: Date) {
    const userId = await this.memberId(email);
    const _id = `${photoId}:${userId}`;
    return this.configs.db.transaction(async (session) => {
      // Take the same document write lock used by edits and deletion, without changing the editor revision.
      const config = await this.configs
        .findOneAndUpdate({ _id: carouselId, 'photos.id': photoId }, { $inc: { reactionVersion: 1 } }, { session })
        .lean()
        .exec();
      if (!config || !publicCarousel(config.photos, now ?? new Date()).photos.some((photo) => photo.id === photoId))
        throw new NotFoundException('La foto no esta disponible.');
      if (reaction === null) await this.reactions.deleteOne({ _id }, { session }).exec();
      else
        await this.reactions
          .updateOne(
            { _id },
            { $set: { reaction }, $setOnInsert: { photoId, userId } },
            { upsert: true, runValidators: true, session },
          )
          .exec();
      const [counts] = Object.values(await this.counts([photoId], session));
      return { reaction, counts };
    });
  }

  async upload(files: Express.Multer.File[], revision: number, batch: CarouselBatchDto, now = new Date()) {
    validateCarouselFiles(files);
    if (batch.descriptions.length !== files.length)
      throw new BadRequestException('Los datos no coinciden con las fotos seleccionadas.');
    const { end } = validateCarouselWindow(batch.from, batch.until);
    if (end && +end <= +now) throw new BadRequestException('La vigencia de las fotos ya termino.');
    const current = await this.ensureConfig();
    if (revision !== current.revision)
      throw new ConflictException('El carrusel cambio. Recarga el listado antes de continuar.');
    if (current.photos.length + files.length > carouselPhotoLimit)
      throw new BadRequestException('El carrusel admite hasta 30 fotos propias.');
    const uploads = await Promise.allSettled(
      files.map(async (file, index): Promise<CarouselPhoto> => {
        const uploaded = await this.cloudinary.uploadImageBuffer(file.buffer);
        return {
          id: randomUUID(),
          url: uploaded.secure_url,
          assetId: uploaded.public_id,
          alt: batch.descriptions[index].trim(),
          published: true,
          from: batch.from,
          until: batch.until,
        };
      }),
    );
    const added = uploads.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
    if (added.length !== files.length) {
      await Promise.allSettled(added.map((photo) => this.cloudinary.deleteImage(photo.assetId)));
      throw new ServiceUnavailableException('No se pudieron subir las fotos.');
    }
    // Only remove cloud assets when the database definitively rejected the update.
    try {
      return adminResponse(await this.write(current.revision, [...current.photos, ...added]));
    } catch (error) {
      if (error instanceof ConflictException)
        await Promise.allSettled(added.map((photo) => this.cloudinary.deleteImage(photo.assetId)));
      throw error;
    }
  }

  async save(input: SaveCarouselDto) {
    const current = await this.ensureConfig();
    if (input.revision !== current.revision)
      throw new ConflictException('El carrusel cambio. Recarga el listado antes de continuar.');
    const photos = updateCarouselPhotos(current.photos, input.photos);
    return adminResponse(await this.write(input.revision, photos, input.defaults));
  }

  async remove(id: string, revision: number) {
    const current = await this.current();
    if (revision !== current.revision)
      throw new ConflictException('El carrusel cambio. Recarga el listado antes de continuar.');
    const photo = current.photos.find((item) => item.id === id);
    if (!photo) throw new NotFoundException('La foto no existe.');
    const updated = await this.configs.db.transaction(async (session) => {
      const result = await this.write(
        revision,
        current.photos.filter((item) => item.id !== id),
        undefined,
        session,
      );
      await this.reactions.deleteMany({ photoId: id }, { session }).exec();
      return result;
    });
    await this.cloudinary.deleteImage(photo.assetId).catch(() => undefined);
    return adminResponse(updated);
  }
}
