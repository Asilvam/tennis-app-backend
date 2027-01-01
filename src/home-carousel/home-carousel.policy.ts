import { BadRequestException } from '@nestjs/common';
import { DateTime } from 'luxon';

export const carouselPhotoLimit = 30;
export const carouselUploadLimit = 5;
export const carouselFileLimit = 10_000_000;
const zone = 'America/Santiago';

export interface CarouselDefaults {
  flag: boolean;
  logo: boolean;
}

export function carouselDefaults(value?: Partial<CarouselDefaults>): CarouselDefaults {
  return { flag: value?.flag ?? true, logo: value?.logo ?? true };
}

export interface CarouselPhotoSettings {
  id: string;
  alt: string;
  published: boolean;
  from: string | null;
  until: string | null;
}

export interface CarouselPhoto extends CarouselPhotoSettings {
  url: string;
  assetId: string;
}

function boundary(value: string | null, end = false) {
  const day = value && DateTime.fromISO(value, { zone });
  if (!day) return null;
  if (!day.isValid || day.toISODate() !== value) throw new BadRequestException('Fecha de vigencia invalida.');
  return (end ? day.plus({ days: 1 }) : day).startOf('day');
}

export function validateCarouselWindow(from: string | null, until: string | null) {
  const start = boundary(from);
  const end = boundary(until, true);
  if (start && end && +start >= +end) throw new BadRequestException('Hasta no puede ser anterior a Desde.');
  return { start, end };
}

export function updateCarouselPhotos(photos: CarouselPhoto[], settings: CarouselPhotoSettings[]) {
  const existing = new Map(photos.map((photo) => [photo.id, photo]));
  if (settings.length !== photos.length || new Set(settings.map((photo) => photo.id)).size !== photos.length)
    throw new BadRequestException('Incluye todas las fotos una sola vez.');
  return settings.map(({ id, alt, published, from, until }) => {
    const photo = existing.get(id);
    if (!photo) throw new BadRequestException('La foto no existe.');
    validateCarouselWindow(from, until);
    return { ...photo, alt: alt.trim(), published, from, until };
  });
}

export function publicCarousel(photos: CarouselPhoto[], now: Date) {
  let next = Infinity;
  const visible = [];
  for (const photo of photos) {
    if (!photo.published) continue;
    const start = boundary(photo.from);
    const end = boundary(photo.until, true);
    if (start && +start > +now) next = Math.min(next, +start);
    if (end && +end > +now) next = Math.min(next, +end);
    if ((!start || +start <= +now) && (!end || +end > +now))
      visible.push({ id: photo.id, url: photo.url, alt: photo.alt });
  }
  return { photos: visible, nextChangeAt: Number.isFinite(next) ? new Date(next).toISOString() : null };
}

export function validateCarouselFiles(files: Express.Multer.File[]) {
  if (!files?.length || files.length > carouselUploadLimit)
    throw new BadRequestException('Selecciona entre 1 y 5 fotos.');
  for (const { buffer } of files) {
    if (!buffer || buffer.length < 12)
      throw new BadRequestException('Usa fotos validas JPG, PNG o WebP.');
    if (buffer.length > carouselFileLimit)
      throw new BadRequestException('Cada foto debe pesar hasta 10 MB.');
    const jpeg = buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
    const png = buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
    const webp = buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP';
    if (!jpeg && !png && !webp) throw new BadRequestException('Usa fotos JPG, PNG o WebP.');
  }
}
