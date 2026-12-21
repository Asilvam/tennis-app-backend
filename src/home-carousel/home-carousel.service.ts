import { BadRequestException, ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'crypto';
import { Model, Schema } from 'mongoose';
import { CloudinaryService } from '../cloudinary/cloudinary.service';
import { CarouselBatchDto, SaveCarouselDto } from './home-carousel.dto';
import { type CarouselDefaults, CarouselPhoto, carouselDefaults, carouselPhotoLimit, publicCarousel, updateCarouselPhotos, validateCarouselFiles, validateCarouselWindow } from './home-carousel.policy';

export const HOME_CAROUSEL = 'HomeCarousel';
const carouselId = 'home';
interface CarouselConfig {
  _id: string;
  revision: number;
  photos: CarouselPhoto[];
  defaults?: CarouselDefaults;
}
const photoSchema = new Schema<CarouselPhoto>({
  id: { type: String, required: true },
  url: { type: String, required: true },
  alt: { type: String, default: '' },
  assetId: { type: String, required: true },
  published: { type: Boolean, default: false },
  from: { type: String, default: null },
  until: { type: String, default: null },
}, { _id: false });
export const HomeCarouselSchema = new Schema<CarouselConfig>({
  _id: String,
  revision: { type: Number, default: 0 },
  photos: { type: [photoSchema], default: [] },
  defaults: { flag: { type: Boolean, default: true }, logo: { type: Boolean, default: true } },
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
  ) {}

  private async current(): Promise<CarouselConfig> {
    return await this.configs.findById(carouselId).lean().exec() ?? { _id: carouselId, photos: [], revision: 0 };
  }

  private ensureConfig() {
    return this.configs.findOneAndUpdate(
      { _id: carouselId }, { $setOnInsert: { photos: [], revision: 0 } }, { new: true, upsert: true },
    ).lean().exec();
  }

  async active(now = new Date()) {
    const { photos, defaults } = await this.current();
    return { ...publicCarousel(photos, now), defaults: carouselDefaults(defaults) };
  }

  async list() {
    return adminResponse(await this.current());
  }

  private async write(revision: number, photos: CarouselPhoto[], defaults?: CarouselDefaults) {
    const updated = await this.configs.findOneAndUpdate(
      { _id: carouselId, revision }, { $set: { photos, ...(defaults ? { defaults } : {}) }, $inc: { revision: 1 } },
      { new: true, runValidators: true },
    ).lean().exec();
    if (!updated) throw new ConflictException('El carrusel cambio. Recarga el listado antes de continuar.');
    return updated;
  }

  async upload(files: Express.Multer.File[], revision: number, batch: CarouselBatchDto, now = new Date()) {
    validateCarouselFiles(files);
    if (batch.descriptions.length !== files.length)
      throw new BadRequestException('Los datos no coinciden con las fotos seleccionadas.');
    const { end } = validateCarouselWindow(batch.from, batch.until);
    if (end && +end <= +now) throw new BadRequestException('La vigencia de las fotos ya termino.');
    const current = await this.ensureConfig();
    if (revision !== current.revision) throw new ConflictException('El carrusel cambio. Recarga el listado antes de continuar.');
    if (current.photos.length + files.length > carouselPhotoLimit)
      throw new BadRequestException('El carrusel admite hasta 30 fotos propias.');
    const uploads = await Promise.allSettled(files.map(async (file, index): Promise<CarouselPhoto> => {
      const uploaded = await this.cloudinary.uploadImageBuffer(file.buffer);
      return {
        id: randomUUID(), url: uploaded.secure_url, assetId: uploaded.public_id,
        alt: batch.descriptions[index].trim(), published: true, from: batch.from, until: batch.until,
      };
    }));
    const added = uploads.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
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
    if (input.revision !== current.revision) throw new ConflictException('El carrusel cambio. Recarga el listado antes de continuar.');
    const photos = updateCarouselPhotos(current.photos, input.photos);
    return adminResponse(await this.write(input.revision, photos, input.defaults));
  }

  async remove(id: string, revision: number) {
    const current = await this.current();
    if (revision !== current.revision) throw new ConflictException('El carrusel cambio. Recarga el listado antes de continuar.');
    const photo = current.photos.find((item) => item.id === id);
    if (!photo) throw new NotFoundException('La foto no existe.');
    const updated = await this.write(revision, current.photos.filter((item) => item.id !== id));
    await this.cloudinary.deleteImage(photo.assetId).catch(() => undefined);
    return adminResponse(updated);
  }
}
