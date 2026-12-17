import { strict as assert } from 'node:assert';
import { validateProgrammingDrafts, type OfficialPeriod } from './programming-drafts';
const a = 'aaaaaaaaaaaaaaaaaaaaaaaa', b = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const first = a + ':1:0', second = b + ':1:0';
const periods = new Map<string, OfficialPeriod>([[a,{from:'2027-01-22',to:'2027-01-24'}],[b,{from:'2027-01-23',to:'2027-01-25'}]]);
const turn = (date = '2027-01-23', court = 'Cancha 1') => ({date,court,time:'10:15-12:00'});
const plan = () => ({id:'test-draft',name:'Programación',drawIds:[a,b],from:'2027-01-22',to:'2027-01-25',
  courts:['Cancha 1','Cancha 2'],times:['10:15-12:00'],rest:0,confirmed:true,
  assignments:{[first]:turn(),[second]:turn('2027-01-23','Cancha 2')},fixedMatchIds:[first],
  moves:[{reason:'Lluvia',before:{[first]:turn('2027-01-22')},after:{[first]:turn()}}]});
test('preserves a confirmed plan, accepted turns, assignments and history', () => {
  assert.deepEqual(validateProgrammingDrafts([plan()],periods),[plan()]);
});
test('rejects duplicate championships or court turns and invalid match identifiers',() => {
  const p=plan();
  assert.throws(()=>validateProgrammingDrafts([p,{...p,id:'second'}],periods),/dos programaciones/);
  assert.throws(()=>validateProgrammingDrafts([{...p,assignments:{...p.assignments,[second]:turn()}}],periods),/mismo turno/);
  assert.throws(()=>validateProgrammingDrafts([{...p,assignments:{...p.assignments,'__proto__:1:0':turn()}}],periods),/no pertenece/);
});
test('derives envelope from official dates and rejects newly assigned out-of-period turns', () => {
  assert.throws(()=>validateProgrammingDrafts([{...plan(),assignments:{[first]:turn('2027-01-25')}}],periods),/fuera/);
  const [normalized]=validateProgrammingDrafts([{...plan(),from:'2026-01-01'}],periods);
  assert.equal(normalized.from,'2027-01-22');
  assert.equal(normalized.confirmed,false);
});
test('keeps formerly assigned incompatible turns for explicit reconciliation',() => {
  const p=plan(), changed = new Map(periods);
  changed.set(a,{from:'2027-01-24',to:'2027-01-25'});
  const [next]=validateProgrammingDrafts([p],changed,[p]);
  assert.deepEqual(next.assignments,p.assignments);
  assert.equal(next.confirmed,false);
  assert.deepEqual(next.fixedMatchIds,[first]);
});
test('rejects nonofficial times, invalid dates and unknown accepted turns', () => {
  const p=plan();
  assert.throws(()=>validateProgrammingDrafts([{...p,assignments:{[first]:{...turn(),time:'10:00-11:00'}}}],periods),/turno inválido/);
  assert.throws(()=>validateProgrammingDrafts([{...p,assignments:{[first]:turn('2027-02-30')}}],periods),/Fecha/);
  assert.throws(()=>validateProgrammingDrafts([{...p,fixedMatchIds:[a+':2:0']}],periods),/Lista/);
});
test('permits an empty catalog and a draft with undefined official dates without reservations', () => {
  assert.deepEqual(validateProgrammingDrafts([],periods),[]);
  const unknown = new Map<string,OfficialPeriod>([[a,null]]);
  const [draft]=validateProgrammingDrafts([{...plan(),drawIds:[a],from:'',to:'',confirmed:false,assignments:{},fixedMatchIds:[],moves:[]}],unknown);
  assert.equal(draft.from,''); assert.equal(draft.confirmed,false);
});
