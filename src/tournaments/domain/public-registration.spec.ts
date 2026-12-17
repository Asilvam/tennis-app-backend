import { publicRegistration } from './public-registration';
const now=new Date('2027-01-10T12:00:00Z');
const row={capacity:16,registration:{enabled:true,allowExternal:false,opensAt:new Date('2027-01-04'),closesAt:new Date('2027-01-17'),paymentDeadlineMinutes:1440,memberFee:0,externalFee:0,paymentMethods:[]}};
test('reports real availability including pending active entries',()=>{
  expect(publicRegistration(row,{active:8,confirmed:6,waiting:1},now)).toEqual({registrationAvailable:true,occupied:8,confirmed:6,waiting:1,available:8});
  expect(publicRegistration(row,{active:17,confirmed:16,waiting:2},now).available).toBe(0);
});
test('manual closure, finalized roster and time window prevent enrollment',()=>{
  expect(publicRegistration({...row,registrationClosedAt:now},undefined,now).registrationAvailable).toBe(false);
  expect(publicRegistration({...row,participantsFinalizedAt:now},undefined,now).registrationAvailable).toBe(false);
  expect(publicRegistration(row,undefined,new Date('2027-01-17T23:59:00-03:00')).registrationAvailable).toBe(true);
  expect(publicRegistration(row,undefined,new Date('2027-01-18T00:00:00-03:00')).registrationAvailable).toBe(false);
  expect(publicRegistration(row,undefined,new Date('2027-01-01')).registrationAvailable).toBe(false);
});
test('an unpublished count or missing registration dates cannot invent waitlist capacity',()=>{
  expect(publicRegistration({...row,registration:{...row.registration,opensAt:undefined}},undefined,now)).toEqual({registrationAvailable:false,occupied:0,confirmed:0,waiting:0,available:16});
});
