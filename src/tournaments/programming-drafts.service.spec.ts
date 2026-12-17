import { ConflictException } from '@nestjs/common';
import { TournamentsService } from './tournaments.service';

const id = 'aaaaaaaaaaaaaaaaaaaaaaaa';
function setup() {
  let current: { revision: number; plans: unknown[] } | null = null;
  const query = (read: () => unknown) => ({ lean: () => ({ exec: async () => read() }) });
  const catalog = {
    findById: () => query(() => current ? structuredClone(current) : null),
    findOneAndUpdate: jest.fn((filter, update, options) => query(() => {
      if ((current?.revision ?? 0) !== filter.revision) {
        if (options.upsert) throw Object.assign(new Error('duplicate key'), { code: 11000 });
        return null;
      }
      current = { revision: filter.revision + update.$inc.revision, plans: update.$set.plans };
      return structuredClone(current);
    })),
  };
  const tournaments = { find: () => ({ select: () => query(() => [
    { _id: id, startsAt: new Date('2027-01-22'), endsAt: new Date('2027-01-24') },
  ]) }) };
  const members = { findOneByEmail: async () => ({ _id: id, role: 'admin', statePlayer: true }) };
  const service = new TournamentsService(tournaments as any, {} as any, {} as any, catalog as any, members as any);
  return { service,catalog };
}
const draft = { id:'p',name:'Prueba',drawIds:[id],from:'2027-01-22',to:'2027-01-24',rest:0,courts:[],assignments:{} };
test('saves and recovers without a browser; stale revisions cannot overwrite the saved catalog',async()=>{
  const {service,catalog}=setup();
  expect(await service.listProgrammingDrafts('admin')).toEqual({revision:0,plans:[]});
  const saved=await service.saveProgrammingDrafts('admin',0,[draft]);
  expect(saved.revision).toBe(1);
  expect(await service.listProgrammingDrafts('admin')).toEqual(saved);
  await expect(service.saveProgrammingDrafts('admin',0,[])).rejects.toBeInstanceOf(ConflictException);
  expect(catalog.findOneAndUpdate).toHaveBeenCalledTimes(1);
  expect(await service.listProgrammingDrafts('admin')).toEqual(saved);
});
test('simultaneous initial saves allow only one writer',async()=>{
  const {service}=setup();
  const results=await Promise.allSettled([service.saveProgrammingDrafts('admin',0,[draft]),service.saveProgrammingDrafts('admin',0,[])]);
  expect(results.filter(result=>result.status==='fulfilled')).toHaveLength(1);
  expect(results.filter(result=>result.status==='rejected')).toHaveLength(1);
  expect((await service.listProgrammingDrafts('admin')).revision).toBe(1);
});
