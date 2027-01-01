import { randomUUID } from 'node:crypto';
import { createConnection } from 'mongoose';
import { NewsCTQ, NewsCTQSchema } from '../src/news-ctq/entities/news-ctq.entity';
import { NewsPublication, NewsPublicationSchema } from '../src/news-ctq/entities/news-publication.entity';
import { NewsPublicationService } from '../src/news-ctq/news-publication.service';

const port = process.env.NEWS_TEST_MONGO_PORT;
const localSuite = port ? describe : describe.skip;

localSuite('Monthly news on local MongoDB', () => {
  it('filters before limiting, expires at the Chile boundary, returns next month and honors archiving', async () => {
    if (!port || !/^\d{1,5}$/.test(port)) throw new Error('Use a local MongoDB port.');
    const db = await createConnection(`mongodb://127.0.0.1:${port}/news_test_${randomUUID()}`).asPromise();
    try {
      const service = new NewsPublicationService(
        db.model(NewsPublication.name, NewsPublicationSchema),
        db.model(NewsCTQ.name, NewsCTQSchema),
      );
      const created = new Date('2026-12-17T12:00Z');
      const recurring = await service.create({
        titulo: 'Recuerda pagar tu mensualidad por la app', estado: 'publicado', tipo: 'aviso',
        prioridad: 'urgente', vigenciaMensual: { desdeDia: 1, hastaDia: 5 },
      }, created);
      const legacy = await service.create({ titulo: 'Resultado', tipo: 'resultado', estado: 'publicado' }, created);
      const fetch = async (when: string) => (await service.ticker(1, new Date(when))).publicaciones[0];
      await expect(fetch('2027-01-01T02:59:59.999Z')).resolves.toMatchObject({ id: legacy.id });
      await expect(fetch('2027-01-01T03:00:00Z')).resolves.toMatchObject({ id: recurring.id, publicarHasta: '2027-01-06T03:00:00.000Z' });
      await expect(fetch('2027-01-06T02:59:59.999Z')).resolves.toMatchObject({ id: recurring.id });
      await expect(fetch('2027-01-06T03:00:00Z')).resolves.toMatchObject({ id: legacy.id });
      await expect(fetch('2027-02-01T03:00:00Z')).resolves.toMatchObject({ id: recurring.id });
      await expect(fetch('2027-07-01T04:00:00Z')).resolves.toMatchObject({ id: recurring.id, publicarHasta: '2027-07-06T04:00:00.000Z' });
      await service.update(recurring.id, { estado: 'archivado' });
      await expect(fetch('2027-07-01T04:00:00Z')).resolves.toMatchObject({ id: legacy.id });
    } finally {
      await db.dropDatabase().finally(() => db.close());
    }
  });
});
