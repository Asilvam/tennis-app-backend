import type { INestApplication } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { validateSync } from 'class-validator';
import * as request from 'supertest';
import { AdminGuard } from '../auth/guards/admin.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { JwtStrategy } from '../auth/strategies/jwt.strategy';
import { HomeCarouselController } from './home-carousel.controller';
import { CarouselReactionDto, carouselReactions, type CarouselReactionRow } from './home-carousel.reactions';
import type { CarouselPhoto } from './home-carousel.policy';
import { HomeCarouselService } from './home-carousel.service';

const id = '59b623e6-8763-49a9-88b4-ff8085560845';
const now = new Date('2027-01-05T12:00:00Z');
const zero = { like: 0, love: 0, applause: 0, fire: 0, tennis: 0 };
const query = <T>(value: T) => ({ select: () => query(value), lean: () => query(value), exec: async () => value });

function setup() {
  const config = {
    revision: 1,
    photos: [
      {
        id,
        alt: '',
        assetId: 'club-photo',
        url: 'https://example.invalid/photo.jpg',
        published: true,
        from: null,
        until: null,
      },
    ] as CarouselPhoto[],
  };
  const rows = new Map<string, CarouselReactionRow>();
  const session = {};
  const configs = {
    findById: () => query(config),
    db: { transaction: async (action: (s: object) => unknown) => action(session) },
    findOneAndUpdate: jest.fn((filter, update) => {
      if (filter['photos.id'] && !config.photos.some((p) => p.id === filter['photos.id'])) return query(null);
      if (filter.revision !== undefined && filter.revision !== config.revision) return query(null);
      if (update.$set) {
        config.photos = update.$set.photos;
        config.revision++;
      }
      return query(config);
    }),
  };
  const reactions = {
    updateOne: jest.fn(({ _id }, { $set, $setOnInsert }) => {
      rows.set(_id, { _id, ...$setOnInsert, ...$set });
      return query(undefined);
    }),
    deleteOne: jest.fn(({ _id }) => {
      rows.delete(_id);
      return query(undefined);
    }),
    deleteMany: jest.fn(({ photoId }) => {
      for (const [key, row] of rows) if (row.photoId === photoId) rows.delete(key);
      return query(undefined);
    }),
    find: ({ photoId, userId }) =>
      query([...rows.values()].filter((row) => photoId.$in.includes(row.photoId) && row.userId === userId)),
    aggregate: ([{ $match }]) => {
      const tally = new Map<string, { _id: Omit<CarouselReactionRow, '_id' | 'userId'>; count: number }>();
      for (const { photoId, reaction } of rows.values()) {
        if (!$match.photoId.$in.includes(photoId)) continue;
        const key = `${photoId}:${reaction}`;
        tally.set(key, { _id: { photoId, reaction }, count: (tally.get(key)?.count ?? 0) + 1 });
      }
      return { ...query([...tally.values()]), session: jest.fn() };
    },
  };
  const members = {
    findOne: ({ email, statePlayer }) =>
      query(
        email.endsWith('@example.com') && (email !== 'disabled@example.com' || !statePlayer)
          ? { _id: email.split('@')[0] }
          : null,
      ),
  };
  const cloud = {
    deleteImage: jest.fn().mockResolvedValue(undefined),
    uploadImageBuffer: jest.fn().mockResolvedValue({
      public_id: 'new-cloud-asset',
      secure_url: 'https://example.invalid/photo.jpg',
    }),
  };
  const service = new HomeCarouselService(
    configs as unknown as ConstructorParameters<typeof HomeCarouselService>[0],
    cloud as unknown as ConstructorParameters<typeof HomeCarouselService>[1],
    reactions as unknown as ConstructorParameters<typeof HomeCarouselService>[2],
    members as unknown as ConstructorParameters<typeof HomeCarouselService>[3],
  );
  return { service, config, configs, cloud, reactions, rows, session };
}

describe('Home carousel reactions', () => {
  it('only accepts the five allowed values and protects personal writes and admin stats', () => {
    for (const reaction of carouselReactions)
      expect(validateSync(Object.assign(new CarouselReactionDto(), { reaction }))).toHaveLength(0);
    expect(validateSync(Object.assign(new CarouselReactionDto(), { reaction: 'other' }))).toHaveLength(1);
    const guards = (method: keyof HomeCarouselController) =>
      Reflect.getMetadata(GUARDS_METADATA, HomeCarouselController.prototype[method]);
    expect(guards('reactions')).toBeUndefined();
    for (const method of ['myReactions', 'react', 'undoReaction'] as const)
      expect(guards(method)).toEqual([JwtAuthGuard]);
    expect(guards('adminReactions')).toEqual([JwtAuthGuard, AdminGuard]);
  });

  it('sets, replaces or removes one reaction per member without changing the editorial revision', async () => {
    const { service, config, configs, session } = setup();
    await service.react('a@example.com', id, 'like', now);
    await service.react('a@example.com', id, 'like', now);
    await service.react('a@example.com', id, 'fire', now);
    await service.react('b@example.com', id, 'fire', now);
    expect(config.revision).toBe(1);
    expect(configs.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: 'home', 'photos.id': id },
      { $inc: { reactionVersion: 1 } },
      { session },
    );
    expect(await service.reactionStats(false, now)).toEqual({
      [id]: { like: 0, love: 0, applause: 0, fire: 2, tennis: 0 },
    });
    expect(await service.myReactions('A@example.com', now)).toEqual({ [id]: 'fire' });
    await expect(service.react('a@example.com', id, null, now)).resolves.toMatchObject({
      reaction: null,
      counts: { fire: 1 },
    });
    expect(await service.myReactions('a@example.com', now)).toEqual({});
    expect(await service.myReactions('b@example.com', now)).toEqual({ [id]: 'fire' });
  });

  it('keeps hidden and expired reactions private, restores them and deletes only on permanent removal', async () => {
    const { service, config, cloud, reactions, rows, session } = setup();
    await service.react('a@example.com', id, 'tennis', now);
    config.photos[0].published = false;
    expect(await service.reactionStats(false, now)).toEqual({});
    expect(await service.myReactions('a@example.com', now)).toEqual({});
    expect(await service.reactionStats(true, now)).toMatchObject({ [id]: { tennis: 1 } });
    await expect(service.react('a@example.com', id, null, now)).rejects.toMatchObject({ status: 404 });
    config.photos[0].published = true;
    config.photos[0].until = '2027-01-03';
    expect(await service.reactionStats(false, now)).toEqual({});
    config.photos[0].until = null;
    expect(await service.myReactions('a@example.com', now)).toEqual({ [id]: 'tennis' });
    await expect(service.remove(id, 0)).rejects.toMatchObject({ status: 409 });
    expect(reactions.deleteMany).not.toHaveBeenCalled();
    await service.remove(id, 1);
    expect(reactions.deleteMany).toHaveBeenCalledWith({ photoId: id }, { session });
    expect(cloud.deleteImage).toHaveBeenCalledWith('club-photo');
    expect(await service.reactionStats(true, now)).toEqual({});
    expect(rows.size).toBe(0);
    await expect(service.react('a@example.com', id, 'like', now)).rejects.toMatchObject({ status: 404 });
    expect(rows.size).toBe(0);
  });

  it('rejects unauthenticated or unknown users and rejects institutional slides', async () => {
    const { service, reactions } = setup();
    await expect(service.react(undefined, id, 'like', now)).rejects.toMatchObject({ status: 401 });
    await expect(service.react('unregistered@other.invalid', id, 'like', now)).rejects.toMatchObject({ status: 401 });
    await expect(service.react('disabled@example.com', id, 'like', now)).rejects.toMatchObject({ status: 401 });
    await expect(service.react('disabled@example.com', id, null, now)).rejects.toMatchObject({ status: 401 });
    await expect(service.myReactions('disabled@example.com', now)).rejects.toMatchObject({ status: 401 });
    for (const photo of ['flag', 'logo'])
      await expect(service.react('a@example.com', photo, 'like', now)).rejects.toMatchObject({ status: 404 });
    expect(reactions.updateOne).not.toHaveBeenCalled();
  });

  it.each([
    ['2027-01-05', '2027-01-05T03:00:00Z', '2027-01-06T03:00:00Z'],
    ['2026-09-06', '2026-09-06T04:00:00Z', '2026-09-07T03:00:00Z'],
  ])('allows writes only on the inclusive Santiago day %s', async (day, start, end) => {
    const { service, config } = setup();
    const before = new Date(+new Date(start) - 1);
    const last = new Date(+new Date(end) - 1);
    config.photos[0].from = day;
    config.photos[0].until = day;
    expect(await service.reactionStats(false, before)).toEqual({});
    await expect(service.react('a@example.com', id, 'like', before)).rejects.toMatchObject({ status: 404 });
    await service.react('a@example.com', id, 'like', new Date(start));
    await service.react('a@example.com', id, 'love', last);
    for (const reaction of ['like', null] as const)
      await expect(service.react('a@example.com', id, reaction, new Date(end))).rejects.toMatchObject({ status: 404 });
    expect(await service.reactionStats(true, new Date(end))).toEqual({ [id]: { ...zero, love: 1 } });
    expect(await service.reactionStats(false, new Date(end))).toEqual({});
  });

  it('starts a new publication of the same image at zero without changing the original', async () => {
    const { service, rows } = setup();
    await service.react('a@example.com', id, 'tennis', now);
    const file = { buffer: Buffer.from('89504e470d0a1a0a00000000', 'hex') } as Express.Multer.File;
    const { photos } = await service.upload([file], 1, { descriptions: [''], from: null, until: null }, now);
    expect(photos[1].url).toBe(photos[0].url);
    expect(photos[1].id).not.toBe(id);
    expect(await service.reactionStats(false, now)).toEqual({ [id]: { ...zero, tennis: 1 }, [photos[1].id]: zero });
    expect(rows.size).toBe(1);
  });

  it('checks the clock after acquiring the publication lock, not when the request arrived', async () => {
    const beforeMidnight = new Date('2027-01-06T02:59:59Z');
    const midnight = new Date('2027-01-06T03:00:00Z');
    const { service, config, configs, reactions } = setup();
    config.photos[0].until = '2027-01-05';
    jest.useFakeTimers({ now: beforeMidnight });
    try {
      configs.findOneAndUpdate.mockImplementationOnce(() => {
        jest.setSystemTime(midnight);
        return query(config);
      });
      await expect(service.react('a@example.com', id, 'like')).rejects.toMatchObject({ status: 404 });
      expect(reactions.updateOne).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('uses the same immutable key for concurrent requests from one account', async () => {
    const { service, reactions, rows, session } = setup();
    await Promise.all([
      service.react('a@example.com', id, 'like', now),
      service.react('A@example.com', id, 'love', now),
      service.react('b@example.com', id, 'love', now),
    ]);
    expect(reactions.updateOne.mock.calls.map(([filter]) => filter._id)).toEqual([`${id}:a`, `${id}:a`, `${id}:b`]);
    expect(reactions.updateOne).toHaveBeenCalledWith(
      { _id: `${id}:a` },
      { $set: { reaction: 'love' }, $setOnInsert: { photoId: id, userId: 'a' } },
      { upsert: true, runValidators: true, session },
    );
    expect(rows.size).toBe(2);
    expect(await service.reactionStats(false, now)).toEqual({ [id]: { ...zero, love: 2 } });
  });
});

describe('Home carousel reaction HTTP contract', () => {
  let app: INestApplication;
  const secret = 'local-carousel-test-secret';
  const jwt = new JwtService({ secret });
  const bearer = (email: string, role = 'user') => `Bearer ${jwt.sign({ email, role })}`;
  const route = `/home-carousel/photos/${id}/reaction`;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [HomeCarouselController],
      providers: [
        JwtStrategy,
        { provide: ConfigService, useValue: { get: () => secret } },
        { provide: HomeCarouselService, useValue: setup().service },
      ],
    }).compile();
    app = module.createNestApplication({ logger: false });
    await app.init();
  });

  afterAll(async () => app?.close());

  it('returns only aggregates publicly, protects private selections and prevents caching', async () => {
    const api = request(app.getHttpServer());
    await api.put(route).send({ reaction: 'like' }).expect(401);
    await api.delete(route).expect(401);
    await api.get('/home-carousel/me/reactions').expect(401);
    await api.get('/home-carousel/admin/reactions').set('Authorization', bearer('a@example.com')).expect(403);
    await api.put(route).set('Authorization', bearer('disabled@example.com')).send({ reaction: 'like' }).expect(401);
    await api
      .put(route)
      .set('Authorization', bearer('a@example.com'))
      .send({ reaction: 'like', userId: 'b' })
      .expect(400);
    await api
      .put(route)
      .set('Authorization', bearer('a@example.com'))
      .send({ reaction: 'like' })
      .expect('Cache-Control', 'private, no-store')
      .expect(200, { reaction: 'like', counts: { ...zero, like: 1 } });
    await api
      .get('/home-carousel/reactions')
      .expect('Cache-Control', 'no-store')
      .expect('CDN-Cache-Control', 'no-store')
      .expect(200, { [id]: { ...zero, like: 1 } });
    await api
      .get('/home-carousel/me/reactions')
      .set('Authorization', bearer('b@example.com'))
      .expect('Cache-Control', 'private, no-store')
      .expect(200, {});
    await api
      .get('/home-carousel/admin/reactions')
      .set('Authorization', bearer('a@example.com', 'admin'))
      .expect('Cache-Control', 'private, no-store')
      .expect(200, { [id]: { ...zero, like: 1 } });
  });
});
