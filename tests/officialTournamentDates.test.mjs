import assert from 'node:assert/strict';
import test from 'node:test';
import { validateDateChange } from '../src/tournaments/domain/tournament-dates.ts';
const today='2026-12-16', start='2026-12-20', end='2026-12-22';
const validate=(startsAt,endsAt,sport={})=>validateDateChange({startsAt,endsAt},start,end,today,sport);
test('validates calendar dates and rejects reversed or past periods',()=>{
  assert.equal(validate('2026-12-21','2026-12-23'),null);
  assert.match(validate('2026-02-30','2026-12-23'),/Revisa/);
  assert.match(validate('2026-12-24','2026-12-23'),/Revisa/);
  assert.match(validate('2026-12-01','2026-12-15'),/terminar/);
  assert.match(validate('2026-12-15','2026-12-23'),/pasado/);
});
test('recorded activity allows extension but not excluding previous dates',()=>{
  for (const sport of [{results:{1:{score:'4-1'}}},{series:{1:[{score:'4-0'}]}},{suspended:{'1:0':{}}}]) {
    assert.equal(validate(start,'2026-12-24',sport),null);
    assert.match(validate('2026-12-21','2026-12-24',sport),/actividad deportiva/);
    assert.match(validate(start,'2026-12-21',sport),/actividad deportiva/);
  }
});
test('an in-progress official range may retain its historical start',()=>{
  assert.equal(validateDateChange({startsAt:'2026-12-15',endsAt:'2026-12-24'},'2026-12-15',end,today,{results:{1:{}}}),null);
});
