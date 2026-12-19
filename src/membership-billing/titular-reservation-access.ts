import { Model } from 'mongoose';
import { Register } from '../register/entities/register.entity';
import { BillingMember } from './billing.types';

export function isReservationTitular(person: Pick<BillingMember, 'partnerType'>) {
  return !person.partnerType || person.partnerType === 'Titular';
}

function linkedTitularId(person: Pick<BillingMember, 'partnerType' | 'titularId'>) {
  return (person.partnerType === 'Carga' || person.partnerType === 'Familiar') && person.titularId
    ? String(person.titularId)
    : null;
}

export async function inheritedReservationBlocks(
  members: Model<Register>,
  people: Pick<BillingMember, '_id' | 'partnerType' | 'titularId'>[],
) {
  const ids = [...new Set(people.map(linkedTitularId).filter((id): id is string => id !== null))];
  if (!ids.length) return new Set<string>();
  const rows = await members.find({ _id: { $in: ids }, updatePayment: false })
    .select('_id partnerType').lean().exec();
  const blockedTitulars = new Set(rows.filter(isReservationTitular).map((row) => String(row._id)));
  return new Set(people.flatMap((person) => {
    const titularId = linkedTitularId(person);
    return titularId && blockedTitulars.has(titularId) ? [String(person._id)] : [];
  }));
}
