import 'reflect-metadata';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { AdminGuard } from '../auth/guards/admin.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { HomeCarouselController } from './home-carousel.controller';
import { parseCarouselBatch } from './home-carousel.dto';
import { CarouselPhoto, publicCarousel, updateCarouselPhotos, validateCarouselFiles } from './home-carousel.policy';
import { HomeCarouselService } from './home-carousel.service';

const foto = (id: string, overrides: Partial<CarouselPhoto> = {}): CarouselPhoto => ({
  id, alt: 'Final del club', url: 'https://example.invalid/photo.jpg', assetId: id,
  published: true, from: null, until: null, ...overrides,
});
const asFile = (buffer: Buffer) => ({ buffer } as Express.Multer.File);
const png = () => asFile(Buffer.from('89504e470d0a1a0a00000000', 'hex'));
const batch = { descriptions: ['Final uno', ''], from: '2027-01-01', until: '2027-01-03' };
const beforeBatch = new Date('2026-12-30T15:00:00Z');

describe('Home carousel', () => {
  it('serves both default images for configurations that predate the settings', async () => {
    const model = { findById: () => ({ lean: () => ({ exec: async () => ({ photos: [], revision: 0 }) }) }) };
    const service = new HomeCarouselService(model as any, {} as any, {} as any, {} as any);
    await expect(service.active(beforeBatch)).resolves.toMatchObject({ defaults: { flag: true, logo: true }, photos: [] });
  });

  it('persists both default switches even for an empty carousel', async () => {
    const defaults = { flag: false, logo: false };
    const query = row => ({ lean: () => ({ exec: async () => row }) });
    const model = {
      findOneAndUpdate: jest.fn()
        .mockReturnValueOnce(query({ photos: [], revision: 0 }))
        .mockReturnValueOnce(query({ photos: [], revision: 1, defaults })),
      findById: () => query({ photos: [], revision: 1, defaults }),
    };
    const service = new HomeCarouselService(model as any, {} as any, {} as any, {} as any);
    await expect(service.save({ photos: [], revision: 0, defaults })).resolves.toMatchObject({ revision: 1, defaults });
    expect(model.findOneAndUpdate).toHaveBeenLastCalledWith(
      { _id: 'home', revision: 0 }, { $set: { photos: [], defaults }, $inc: { revision: 1 } },
      { new: true, runValidators: true },
    );
    await expect(service.active(beforeBatch)).resolves.toMatchObject({ defaults, photos: [] });
  });

  it('shows photos in the configured order and only within inclusive Santiago dates', () => {
    const photos = [
      foto('hidden', { published: false }),
      foto('scheduled', { from: '2027-01-01', until: '2027-01-01' }),
      foto('always'),
      foto('expired', { until: '2026-12-30' }),
    ];
    const before = publicCarousel(photos, new Date('2027-01-01T02:59:59Z'));
    expect(before.photos.map(photo => photo.id)).toEqual(['always']);
    expect(before.nextChangeAt).toBe('2027-01-01T03:00:00.000Z');
    const visible = publicCarousel(photos, new Date('2027-01-01T03:00:00Z'));
    expect(visible.photos.map(photo => photo.id)).toEqual(['scheduled', 'always']);
    expect(visible.photos[0]).not.toHaveProperty('assetId');
    expect(visible.nextChangeAt).toBe('2027-01-02T03:00:00.000Z');
    expect(publicCarousel(photos, new Date('2027-01-02T03:00:00Z')).photos.map(photo => photo.id)).toEqual(['always']);
  });

  it('handles a Chilean daylight-saving day without using a fixed 24-hour window', () => {
    const photos = [foto('summer', { from: '2026-09-06', until: '2026-09-06' })];
    expect(publicCarousel(photos, new Date('2026-09-06T03:59:59Z')).nextChangeAt).toBe('2026-09-06T04:00:00.000Z');
    expect(publicCarousel(photos, new Date('2026-09-06T04:00:00Z')).nextChangeAt).toBe('2026-09-07T03:00:00.000Z');
  });

  it('reorders known photos without overwriting the stored image URL or Cloudinary ID', () => {
    const photos = [foto('a'), foto('b')];
    const settings = [{ ...foto('b', { url: 'fake', assetId: 'fake', alt: ' Otra foto ' }) }, foto('a', { published: false })];
    const reordered = updateCarouselPhotos(photos, settings);
    expect(reordered.map(photo => photo.id)).toEqual(['b', 'a']);
    expect(reordered[0]).toMatchObject({ alt: 'Otra foto', url: photos[1].url, assetId: 'b' });
    expect(reordered[1].published).toBe(false);
    expect(() => updateCarouselPhotos(photos, [foto('a'), foto('a')])).toThrow();
    expect(() => updateCarouselPhotos(photos, [foto('a'), foto('c')])).toThrow();
  });

  it('allows a photo to be shown without a description', () => {
    const photos = updateCarouselPhotos([foto('a')], [foto('a', { alt: '  ', published: true })]);
    expect(publicCarousel(photos, beforeBatch).photos).toMatchObject([{ id: 'a', alt: '' }]);
  });

  it.each([{ from: '2027-02-30' }, { from: '2027-02-10', until: '2027-02-09' }])(
    'rejects invalid publication settings %j', (overrides) => {
      expect(() => updateCarouselPhotos([foto('a')], [foto('a', overrides)])).toThrow();
    },
  );

  it('accepts a batch of supported images and rejects invalid files and sizes', () => {
    expect(() => validateCarouselFiles([png(), png()])).not.toThrow();
    expect(() => validateCarouselFiles(Array.from({ length: 6 }, png))).toThrow();
    expect(() => validateCarouselFiles([asFile(Buffer.from('<svg>invalid</svg>'))])).toThrow();
    const atLimit = Buffer.alloc(10_000_000);
    png().buffer.copy(atLimit);
    expect(() => validateCarouselFiles([asFile(atLimit)])).not.toThrow();
    expect(() => validateCarouselFiles([asFile(Buffer.concat([atLimit, Buffer.alloc(1)]))])).toThrow('hasta 10 MB');
  });

  it('requires an authenticated administrator for every administrative action', () => {
    for (const method of ['list', 'upload', 'save', 'remove'] as const)
      expect(Reflect.getMetadata(GUARDS_METADATA, HomeCarouselController.prototype[method])).toEqual([JwtAuthGuard, AdminGuard]);
    expect(Reflect.getMetadata(GUARDS_METADATA, HomeCarouselController.prototype.active)).toBeUndefined();
  });

  it('publishes a whole batch with its chosen order and shared window in one write', async () => {
    const current = { _id: 'home', revision: 1, photos: [foto('first')] };
    const query = (row) => ({ lean: () => ({ exec: async () => row }) });
    const model = { findOneAndUpdate: jest.fn()
      .mockReturnValueOnce(query(current))
      .mockImplementationOnce((_filter, update) => query({ revision: 2, photos: update.$set.photos })) };
    const cloud = { uploadImageBuffer: jest.fn().mockResolvedValue({ secure_url: 'https://example.invalid/new.jpg', public_id: 'image' }) };
    const service = new HomeCarouselService(model as any, cloud as any, {} as any, {} as any);
    const result = await service.upload([png(), png()], 1, batch, beforeBatch);
    expect(cloud.uploadImageBuffer).toHaveBeenCalledTimes(2);
    expect(model.findOneAndUpdate.mock.calls[1][0]).toEqual({ _id: 'home', revision: 1 });
    expect(result.photos.slice(1)).toEqual(batch.descriptions.map(alt => expect.objectContaining({
      alt, published: true, from: batch.from, until: batch.until,
    })));
    expect(await publicCarousel(model.findOneAndUpdate.mock.calls[1][1].$set.photos, beforeBatch).photos).toHaveLength(1);
    expect(result.photos[1]).not.toHaveProperty('assetId');
  });

  it('does not upload if the editor revision is already stale', async () => {
    const model = { findOneAndUpdate: () => ({ lean: () => ({ exec: async () => ({ photos: [], revision: 2 }) }) }) };
    const cloud = { uploadImageBuffer: jest.fn() };
    const service = new HomeCarouselService(model as any, cloud as any, {} as any, {} as any);
    await expect(service.upload([png(), png()], 1, batch, beforeBatch)).rejects.toMatchObject({ status: 409 });
    expect(cloud.uploadImageBuffer).not.toHaveBeenCalled();
  });

  it('does not save a partial batch and cleans up images already uploaded', async () => {
    const model = { findOneAndUpdate: jest.fn(() => ({ lean: () => ({ exec: async () => ({ photos: [], revision: 0 }) }) })) };
    const cloud = {
      uploadImageBuffer: jest.fn()
        .mockResolvedValueOnce({ secure_url: 'https://example.invalid/new.jpg', public_id: 'partial' })
        .mockRejectedValueOnce(new Error('Cloudinary unavailable')),
      deleteImage: jest.fn(),
    };
    const service = new HomeCarouselService(model as any, cloud as any, {} as any, {} as any);
    await expect(service.upload([png(), png()], 0, batch, beforeBatch)).rejects.toMatchObject({ status: 503 });
    expect(model.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(cloud.deleteImage).toHaveBeenCalledWith('partial');
  });

  it('rejects invalid metadata or expired batches before using Cloudinary', async () => {
    const cloud = { uploadImageBuffer: jest.fn() };
    const service = new HomeCarouselService({} as any, cloud as any, {} as any, {} as any);
    expect(parseCarouselBatch(JSON.stringify(batch))).toMatchObject(batch);
    expect(() => parseCarouselBatch(JSON.stringify({ ...batch, published: false }))).toThrow();
    await expect(service.upload([png()], 0, batch, beforeBatch)).rejects.toMatchObject({ status: 400 });
    await expect(service.upload([png(), png()], 0, batch, new Date('2027-01-04T03:00:00Z')))
      .rejects.toMatchObject({ status: 400 });
    expect(cloud.uploadImageBuffer).not.toHaveBeenCalled();
  });
});
