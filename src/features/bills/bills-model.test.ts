import { describe, expect, it } from 'vitest';
import { updateBillSchema } from './bills-model';

describe('updateBillSchema', () => {
  it('leaves fields out when the caller did not send them', () => {
    const update = {
      id: 'bill-1',
      payScheduleId: '7f8b1c52-3a0e-4c55-9d1e-2f6a4b8c9d10',
    };
    expect(updateBillSchema.parse(update)).toEqual(update);
  });

  it('keeps an explicit auto-pay change', () => {
    const update = { id: 'bill-1', isAutoPay: false };
    expect(updateBillSchema.parse(update)).toEqual(update);
  });
});
