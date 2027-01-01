import 'reflect-metadata';
import { Error as MongooseError, Model } from 'mongoose';
import { validate } from 'class-validator';
import { NewsPublicationDto } from './dto/news-publication.dto';
import { NewsCTQ } from './entities/news-ctq.entity';
import { NewsPublication } from './entities/news-publication.entity';
import { NewsPublicationService } from './news-publication.service';

const now = new Date('2026-12-17T12:00:00Z');
const id = '507f1f77bcf86cd799439011';

function fixture(overrides: Partial<NewsPublication> = {}) {
  const row = {
    _id: id,
    titulo: 'Aviso CTQ',
    resumen: null,
    url: null,
    tipo: 'aviso',
    prioridad: 1,
    estado: 'borrador',
    publicarDesde: null,
    publicarHasta: null,
    fechaPublicacion: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
  return Object.assign(row, { save: jest.fn().mockResolvedValue(row) });
}

function query<T>(result: T) {
  return {
    sort: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue(result),
  };
}

function setup(rows: ReturnType<typeof fixture>[] = []) {
  const manualQuery = query(rows);
  const rssQuery = query([
    { _id: 'feed-1', titulo: 'Tenis internacional', fecha: now, url: 'https://example.invalid/tenis' },
  ]);
  const row = fixture();
  const createModel = jest.fn((defaults) => Object.assign(row, defaults));
  const manual = Object.assign(createModel, {
    find: jest.fn().mockReturnValue(manualQuery),
    aggregate: jest.fn().mockReturnValue(query(rows)),
    findById: jest.fn().mockReturnValue(query(row)),
    countDocuments: jest.fn().mockReturnValue(query(rows.length)),
    updateMany: jest.fn().mockReturnValue(query({ modifiedCount: 1 })),
  });
  const rss = { find: jest.fn().mockReturnValue(rssQuery) };
  const service = new NewsPublicationService(
    manual as unknown as Model<NewsPublication>,
    rss as unknown as Model<NewsCTQ>,
  );
  return { service, manual, rss, row, manualQuery, rssQuery };
}

describe('NewsPublicationService', () => {
  it('archives only published one-time posts with an elapsed deadline, keeping their dates', async () => {
    const { service, manual } = setup();
    await service.archiveExpired(now);
    expect(manual.updateMany).toHaveBeenCalledWith({
      estado: 'publicado', vigenciaMensual: null, publicarHasta: { $type: 'date', $lte: now },
    }, { $set: { estado: 'archivado' }, $inc: { __v: 1 } });
  });

  it('rejects editing a post after expiry while the automatic archive is pending', async () => {
    const { service, manual } = setup();
    const expired = fixture({ estado: 'publicado', publicarHasta: now });
    manual.findById.mockReturnValueOnce(query(expired));
    await expect(service.update(id, { titulo: 'Cambio tardío' }, now)).rejects.toMatchObject({ status: 409 });
    expect(expired.save).not.toHaveBeenCalled();
  });

  it.each([
    ['noticia', 'normal', 0], ['ctq', 'normal', 0], ['resultado', 'normal', 0],
    ['importante', 'urgente', 2], ['en_vivo', 'alta', 1], ['aviso', 'normal', 0],
  ] as const)(
    'fixes the priority of %s to %s',
    async (tipo, prioridad, rank) => {
      const legacyPriority = prioridad === 'normal' ? 'urgente' : 'normal';
      const dto = Object.assign(new NewsPublicationDto(), { titulo: 'Titular de prueba', tipo, prioridad: legacyPriority });
      expect(await validate(dto)).toEqual([]);
      const { service, row } = setup();
      await expect(service.create(dto, now)).resolves.toMatchObject({ tipo, prioridad });
      expect(row.prioridad).toBe(rank);
      expect(row.save).toHaveBeenCalledTimes(1);
    },
  );

  it('recalculates priority when changing a publication type', async () => {
    const { service, row } = setup();
    await expect(service.update(id, { tipo: 'importante' }, now)).resolves.toMatchObject({ prioridad: 'urgente' });
    expect(row.prioridad).toBe(2);
    await expect(service.update(id, { tipo: 'en_vivo' }, now)).resolves.toMatchObject({ prioridad: 'alta' });
    expect(row.prioridad).toBe(1);
    await expect(service.update(id, { tipo: 'aviso', prioridad: 'urgente' }, now)).resolves.toMatchObject({ prioridad: 'normal' });
    expect(row.prioridad).toBe(0);
  });

  it('creates drafts by default and projects only the editorial fields', async () => {
    const { service, row } = setup();
    const result = await service.create({ titulo: 'Bienvenida' }, now);
    expect(row.save).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      id,
      titulo: 'Bienvenida',
      tipo: 'ctq',
      prioridad: 'normal',
      estado: 'borrador',
      fechaPublicacion: null,
    });
    expect(result).not.toHaveProperty('_id');
    expect(result).not.toHaveProperty('save');
  });

  it('creates a scheduled publication using the server clock and preserves the explicit offset', async () => {
    const { service } = setup();
    await expect(
      service.create(
        {
          titulo: 'Mantencion',
          estado: 'publicado',
          tipo: 'aviso',
          prioridad: 'urgente',
          publicarDesde: '2026-12-18T08:00:00-03:00',
          publicarHasta: '2026-12-19T22:00:00-03:00',
          url: '/dashboard',
        },
        now,
      ),
    ).resolves.toMatchObject({
      prioridad: 'normal',
      fechaPublicacion: now.toISOString(),
      publicarDesde: '2026-12-18T11:00:00.000Z',
      publicarHasta: '2026-12-20T01:00:00.000Z',
      url: '/dashboard',
    });
  });

  it('rejects missing titles, invalid windows, expired publishing and new archived items without saving', async () => {
    const { service, row } = setup();
    await expect(service.create({}, now)).rejects.toMatchObject({ status: 400 });
    await expect(service.create({ titulo: 'Aviso', estado: 'archivado' }, now)).rejects.toMatchObject({ status: 400 });
    await expect(
      service.create({ titulo: 'Aviso', publicarDesde: now.toISOString(), publicarHasta: now.toISOString() }, now),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.create({ titulo: 'Aviso', estado: 'publicado', publicarHasta: now.toISOString() }, now),
    ).rejects.toMatchObject({ status: 400 });
    expect(row.save).not.toHaveBeenCalled();
  });

  it.each([
    'javascript:alert(1)',
    '//example.invalid',
    '/\\example.invalid',
    'https://user@example.invalid',
    'http://example.invalid',
  ])('rejects unsafe CTA %s', async (url) => {
    const { service, row } = setup();
    await expect(service.create({ titulo: 'Aviso', url }, now)).rejects.toMatchObject({ status: 400 });
    expect(row.save).not.toHaveBeenCalled();
  });

  it('checks merged dates on partial edits and allows clearing dates, summary and link', async () => {
    const { service, row } = setup();
    row.publicarDesde = now;
    await expect(service.update(id, { publicarHasta: now.toISOString() }, now)).rejects.toMatchObject({ status: 400 });
    expect(row.save).not.toHaveBeenCalled();
    await expect(
      service.update(id, { publicarDesde: null, publicarHasta: null, resumen: null, url: null }, now),
    ).resolves.toMatchObject({ publicarDesde: null, publicarHasta: null, resumen: null, url: null });
  });

  it('publishes a draft, preserves publication time on ordinary edits, and archives without deleting', async () => {
    const { service } = setup();
    await expect(service.update(id, { estado: 'publicado' }, now)).resolves.toMatchObject({
      estado: 'publicado',
      fechaPublicacion: now.toISOString(),
    });
    await expect(service.update(id, { titulo: 'Editado' }, new Date(now.getTime() + 1000))).resolves.toMatchObject({
      fechaPublicacion: now.toISOString(),
    });
    await expect(service.update(id, { estado: 'archivado' }, now)).resolves.toMatchObject({
      estado: 'archivado',
      fechaPublicacion: now.toISOString(),
    });
  });

  it('returns actionable invalid, missing and conflicting edit errors', async () => {
    const { service, manual, row } = setup();
    await expect(service.update('invalid', { titulo: 'Aviso' })).rejects.toMatchObject({ status: 400 });
    await expect(service.update(id, {})).rejects.toMatchObject({ status: 400 });
    manual.findById.mockReturnValueOnce(query(null));
    await expect(service.update(id, { titulo: 'Aviso' })).rejects.toMatchObject({ status: 404 });
    row.save.mockRejectedValueOnce(Object.create(MongooseError.VersionError.prototype));
    await expect(service.update(id, { titulo: 'Cambio concurrente' })).rejects.toMatchObject({ status: 409 });
  });

  it('filters the inclusive start and exclusive end, then fills the limit with RSS', async () => {
    const manualRow = fixture({
      estado: 'publicado',
      publicarDesde: now,
      fechaPublicacion: new Date(now.getTime() - 1000),
    });
    const { service, manual, rssQuery } = setup([manualRow]);
    const result = await service.ticker(2, now);
    expect(manual.aggregate).toHaveBeenCalledWith([{ $match: {
      estado: 'publicado',
      fechaPublicacion: { $lte: now },
      $or: [
        {
          vigenciaMensual: null,
          $and: [
            { $or: [{ publicarDesde: null }, { publicarDesde: { $lte: now } }] },
            { $or: [{ publicarHasta: null }, { publicarHasta: { $gt: now } }] },
          ],
        },
        { 'vigenciaMensual.desdeDia': { $lte: 17 }, 'vigenciaMensual.hastaDia': { $gte: 17 } },
      ],
    } }, { $set: { prioridad: { $switch: { branches: [
      { case: { $eq: ['$tipo', 'importante'] }, then: 2 },
      { case: { $eq: ['$tipo', 'en_vivo'] }, then: 1 },
    ], default: 0 } } } }, {
      $sort: { prioridad: -1, fechaPublicacion: -1, _id: -1 },
    }, { $limit: 2 }]);
    expect(rssQuery.limit).toHaveBeenCalledWith(1);
    expect(result.publicaciones).toMatchObject([
      { origen: 'manual', prioridad: 'normal', fecha: now.toISOString() },
      { origen: 'rss', tipo: 'noticia', fuente: 'Punto de Break' },
    ]);
    expect(result.publicaciones[0]).not.toHaveProperty('estado');
  });

  it('does not query RSS when the manual items fill the limit', async () => {
    const { service, rss } = setup([fixture({ fechaPublicacion: now })]);
    await expect(service.ticker(1, now)).resolves.toMatchObject({ publicaciones: [{ origen: 'manual' }] });
    expect(rss.find).not.toHaveBeenCalled();
  });

  it('rejects reversed monthly days and mixed date modes', async () => {
    const { service, row } = setup();
    await expect(service.create({ titulo: 'Aviso', vigenciaMensual: { desdeDia: 5, hastaDia: 1 } }, now))
      .rejects.toMatchObject({ status: 400 });
    await expect(service.create({
      titulo: 'Aviso', vigenciaMensual: { desdeDia: 1, hastaDia: 5 }, publicarHasta: now.toISOString(),
    }, now)).rejects.toMatchObject({ status: 400 });
    expect(row.save).not.toHaveBeenCalled();
  });

  it('paginates the administrative list without limiting it to visible items', async () => {
    const { service, manual, manualQuery } = setup([fixture({ estado: 'archivado', tipo: 'importante', prioridad: 0 })]);
    await expect(service.list(3, 2)).resolves.toMatchObject({
      publicaciones: [{ estado: 'archivado', prioridad: 'urgente' }],
      page: 3,
      limit: 2,
      total: 1,
    });
    expect(manual.find).toHaveBeenCalledWith();
    expect(manualQuery.skip).toHaveBeenCalledWith(4);
    expect(manualQuery.limit).toHaveBeenCalledWith(2);
  });
});
