import { beforeEach, describe, expect, it, vi } from 'vitest';
import ExcelJS from 'exceljs';

const { findMany } = vi.hoisted(() => ({
  findMany: vi.fn()
}));

vi.mock('../config/prisma', () => ({
  prisma: {
    asset: { findMany }
  }
}));

import { confirmAssetImport, previewAssetImport } from './asset-import.service';
import { AssetCategory } from '@prisma/client';

const file = {
  originalname: 'assets.csv',
  buffer: Buffer.from('Item,Description,Quantity,Category\nSensor,Prototype sensor,2,IOT')
};

describe('asset import', () => {
  beforeEach(() => {
    findMany.mockReset().mockResolvedValue([]);
  });

  it('rejects confirmation data that differs from the signed spreadsheet preview', async () => {
    const preview = await previewAssetImport(file, 'admin-user');

    await expect(confirmAssetImport(file, 'admin-user', {
      previewToken: preview.previewToken,
      approveZeroPrice: true,
      rows: [{
        rowNumber: 2,
        name: 'Altered sensor',
        description: 'Prototype sensor',
        quantity: 2,
        category: AssetCategory.IOT_PROTOTYPING,
        warningsApproved: false
      }]
    })).rejects.toMatchObject({ code: 'IMPORT_ROW_MISMATCH' });
  });

  it('previews XLSX rows using the same category mapping as CSV imports', async () => {
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Inventory');
    worksheet.addRow(['Item', 'Description', 'Quantity', 'Category']);
    worksheet.addRow(['Sensor', 'Prototype sensor', 2, 'IOT']);
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());

    const preview = await previewAssetImport({ originalname: 'assets.xlsx', buffer }, 'admin-user');

    expect(preview.sheetName).toBe('Inventory');
    expect(preview.rows[0]).toMatchObject({
      rowNumber: 2,
      item: 'Sensor',
      quantityRaw: '2',
      quantity: 2,
      category: AssetCategory.IOT_PROTOTYPING
    });
  });
});
