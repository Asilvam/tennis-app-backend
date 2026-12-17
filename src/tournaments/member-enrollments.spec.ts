import { ForbiddenException } from '@nestjs/common';
import { TournamentEnrollmentService } from './tournament-enrollment.service';
const id='aaaaaaaaaaaaaaaaaaaaaaaa';
test('my enrollments use the authenticated member id and do not expose contact or internal payment evidence',async()=>{
 const profile={_id:id,email:'member@example.test',statePlayer:true};
 const row={_id:'bbbbbbbbbbbbbbbbbbbbbbbb',tournamentId:id,publicReference:'tournament-cccccccc-cccc-4ccc-8ccc-cccccccccccc',status:'ACTIVE',
   participants:[{name:'Member',email:profile.email,category:'3',cellular:'SECRET'},{name:'Partner',email:'other@example.test',category:'3',cellular:'SECRET'}],
   payment:{amount:10000,currency:'CLP',method:'BANK_TRANSFER',status:'PENDING',bankReference:'PRIVATE',checkoutUrl:'SECRET',collectorId:'SECRET'}};
 const find=jest.fn(()=>({select:()=>({sort:()=>({lean:()=>({exec:async()=>[row]})})})}));
 const service=new TournamentEnrollmentService({} as any,{find} as any,{findOneByEmail:async()=>profile} as any,{} as any,{} as any,{} as any,{} as any);
 const [result]=await service.mine(profile.email);
 expect(find).toHaveBeenCalledWith({participants:{$elemMatch:{type:'MEMBER',memberId:id}}});
 expect(result.payment).toEqual({amount:10000,currency:'CLP',method:'BANK_TRANSFER',status:'PENDING',transferReported:true});
 expect(result.participants).toEqual([{name:'Member',category:'3'},{name:'Partner',category:'3'}]);
 expect(result.canReportTransfer).toBe(true);
 expect(JSON.stringify(result)).not.toMatch(/SECRET|PRIVATE|@example/);
});
test('inactive accounts cannot recover enrollments',async()=>{
 const find=jest.fn();
 const service=new TournamentEnrollmentService({} as any,{find} as any,{findOneByEmail:async()=>({_id:id,statePlayer:false})} as any,{} as any,{} as any,{} as any,{} as any);
 await expect(service.mine('member@example.test')).rejects.toBeInstanceOf(ForbiddenException);
 expect(find).not.toHaveBeenCalled();
});
