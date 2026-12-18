import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { getModelToken } from '@nestjs/mongoose';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import request = require('supertest');
import { JwtStrategy } from '../src/auth/strategies/jwt.strategy';
import { NewsCTQController } from '../src/news-ctq/news-ctq.controller';
import { NewsCTQService } from '../src/news-ctq/news-ctq.service';
import { NewsPublicationAdminGuard } from '../src/news-ctq/news-publication-admin.guard';
import { NewsPublicationController } from '../src/news-ctq/news-publication.controller';
import { NewsPublicationService } from '../src/news-ctq/news-publication.service';
import { Register } from '../src/register/entities/register.entity';

describe('News publication HTTP contract', () => {
  const secret = 'isolated-news-test-secret';
  const legacyResponse = { noticias: [{ titulo: 'Titular RSS', fuente: 'ATP Tour' }] };
  const tickerResponse = { publicaciones: [{ titulo: 'Comunicado CTQ', origen: 'manual' }] };
  const id = '507f1f77bcf86cd799439011';
  const service = {
    create: jest.fn().mockImplementation((input) => ({ id, ...input })),
    update: jest.fn().mockImplementation((id, input) => ({ id, ...input })),
    list: jest.fn().mockReturnValue({ publicaciones: [], total: 0 }),
    ticker: jest.fn().mockReturnValue(tickerResponse),
  };
  const rss = {
    getFormattedNews: jest.fn().mockReturnValue(legacyResponse),
    getNewsByDate: jest.fn().mockReturnValue(legacyResponse),
  };
  const members = {
    findOne: jest.fn().mockImplementation(({ email }: { email: string }) => ({
      select: () => ({
        lean: () => ({
          exec: async () => ({
            role: email === 'member@example.invalid' ? 'user' : 'admin',
            statePlayer: email !== 'inactive@example.invalid',
          }),
        }),
      }),
    })),
  };
  let app: INestApplication;
  let jwt: JwtService;
  const bearer = (email = 'admin@example.invalid', role = 'admin') =>
    'Bearer ' + jwt.sign({ email, role }, { expiresIn: '5m' });

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [PassportModule.register({ defaultStrategy: 'jwt' }), JwtModule.register({ secret })],
      controllers: [NewsCTQController, NewsPublicationController],
      providers: [
        JwtStrategy,
        NewsPublicationAdminGuard,
        { provide: ConfigService, useValue: { get: () => secret } },
        { provide: getModelToken(Register.name), useValue: members },
        { provide: NewsCTQService, useValue: rss },
        { provide: NewsPublicationService, useValue: service },
      ],
    }).compile();
    app = module.createNestApplication({ logger: false });
    app.useGlobalPipes(new ValidationPipe({ transform: true }));
    await app.listen(0, '127.0.0.1');
    jwt = module.get(JwtService);
  });

  beforeEach(() => jest.clearAllMocks());
  afterAll(async () => {
    await app?.close();
  });

  it('preserves the old public RSS response and date filters', async () => {
    await request(app.getHttpServer()).get('/news-ctq').expect(200, legacyResponse);
    await request(app.getHttpServer()).get('/news-ctq?from=2026-12-01&to=2026-12-17').expect(200, legacyResponse);
    expect(rss.getFormattedNews).toHaveBeenCalledTimes(1);
    expect(rss.getNewsByDate).toHaveBeenCalledWith('2026-12-01', '2026-12-17');
  });

  it('exposes the ticker without login, sets no-store and validates the bounded limit', async () => {
    const api = request(app.getHttpServer());
    await api.get('/news-ctq/ticker').expect('Cache-Control', 'no-store').expect(200, tickerResponse);
    await api.get('/news-ctq/ticker?limit=2').expect(200, tickerResponse);
    expect(service.ticker.mock.calls).toEqual([[10], [2]]);
    for (const query of ['limit=0', 'limit=51', 'limit=', 'limit=1e1', 'limit=1&limit=2', 'other=1'])
      await api.get('/news-ctq/ticker?' + query).expect(400);
    expect(service.ticker).toHaveBeenCalledTimes(2);
  });

  it('requires valid authentication on all admin routes', async () => {
    const api = request(app.getHttpServer());
    await api.get('/news-ctq/admin').expect(401);
    await api.post('/news-ctq/admin').send({ titulo: 'Prueba' }).expect(401);
    await api
      .patch('/news-ctq/admin/' + id)
      .send({ estado: 'archivado' })
      .expect(401);
    await api.get('/news-ctq/admin').set('Authorization', 'Bearer invalid').expect(401);
    expect(service.list).not.toHaveBeenCalled();
    expect(service.create).not.toHaveBeenCalled();
    expect(service.update).not.toHaveBeenCalled();
  });

  it('validates the nested monthly rule at the HTTP boundary', async () => {
    const create = () => request(app.getHttpServer()).post('/news-ctq/admin').set('Authorization', bearer());
    await create().send({ titulo: 'Mensualidad', vigenciaMensual: { desdeDia: 1, hastaDia: 5 } }).expect(201);
    for (const vigenciaMensual of [[], { desdeDia: '1', hastaDia: 5 }, { desdeDia: 1 }, { desdeDia: 1, hastaDia: 29 }, { desdeDia: 1, hastaDia: 5, extra: true }]) {
      await create().send({ titulo: 'Mensualidad', vigenciaMensual }).expect(400);
    }
    expect(service.create).toHaveBeenCalledTimes(1);
  });

  it('checks the current role and account status, not just claims in the token', async () => {
    const api = request(app.getHttpServer());
    await api.get('/news-ctq/admin').set('Authorization', bearer('member@example.invalid')).expect(403);
    await api
      .post('/news-ctq/admin')
      .set('Authorization', bearer('inactive@example.invalid'))
      .send({ titulo: 'Prueba' })
      .expect(403);
    expect(members.findOne).toHaveBeenCalledWith({ email: 'member@example.invalid' });
    expect(service.list).not.toHaveBeenCalled();
    expect(service.create).not.toHaveBeenCalled();
  });

  it('lets an active admin create, edit and list headlines', async () => {
    const api = request(app.getHttpServer());
    const auth = bearer();
    await api
      .post('/news-ctq/admin')
      .set('Authorization', auth)
      .send({
        titulo: '  Cancha en mantencion  ',
        tipo: 'aviso',
        prioridad: 'alta',
        estado: 'publicado',
        publicarDesde: '2026-12-17T08:00-03:00',
      })
      .expect(201);
    expect(service.create).toHaveBeenCalledWith(
      expect.objectContaining({ titulo: 'Cancha en mantencion', tipo: 'aviso' }),
    );
    await api
      .patch('/news-ctq/admin/' + id)
      .set('Authorization', auth)
      .send({ estado: 'archivado', publicarHasta: null })
      .expect(200);
    expect(service.update).toHaveBeenCalledWith(
      id,
      expect.objectContaining({ estado: 'archivado', publicarHasta: null }),
    );
    await api.get('/news-ctq/admin?page=2&limit=5').set('Authorization', auth).expect(200);
    expect(service.list).toHaveBeenCalledWith(2, 5);
  });

  it('rejects invalid input and fields owned by the server', async () => {
    const api = request(app.getHttpServer());
    for (const payload of [
      { titulo: ' ' },
      { titulo: null },
      { titulo: 'Aviso', estado: null },
      { titulo: 'Aviso', publicarDesde: '2026-12-17T08:00' },
      { titulo: 'Aviso', publicarDesde: '2026-02-30T08:00Z' },
      { titulo: 'Aviso', tipo: 'en-vivo' },
      { titulo: 'Aviso', prioridad: 2 },
      { titulo: 'Aviso', fechaPublicacion: '2026-12-17T08:00Z' },
    ]) {
      await api.post('/news-ctq/admin').set('Authorization', bearer()).send(payload).expect(400);
    }
    expect(service.create).not.toHaveBeenCalled();
  });
});
