import { describe, expect, it } from 'vitest';
import { assertAssetInventoryUpdate } from './asset.service';

describe('asset inventory updates', () => {
  it('prevents reducing total inventory below held plus available units', () => {
    let error: unknown;
    try {
      assertAssetInventoryUpdate(
        { totalQuantity: 5, availableQty: 2 },
        { totalQuantity: 4 },
        3
      );
    } catch (caught) {
      error = caught;
    }

    expect(error).toMatchObject({ status: 422, code: 'INVALID_INVENTORY' });
  });

  it('allows a decrease when available inventory is reduced without discarding held units', () => {
    expect(() => assertAssetInventoryUpdate(
      { totalQuantity: 5, availableQty: 2 },
      { totalQuantity: 4, availableQty: 1 },
      3
    )).not.toThrow();
  });

  it('allows reopening an asset while preserving units held by active requests', () => {
    expect(() => assertAssetInventoryUpdate(
      { totalQuantity: 5, availableQty: 0 },
      { availableQty: 2 },
      3
    )).not.toThrow();
  });
});
