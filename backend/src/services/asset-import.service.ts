import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { basename, extname } from 'node:path';
import { Readable } from 'node:stream';
import ExcelJS from 'exceljs';
import { AssetCategory, Prisma } from '@prisma/client';
import { prisma } from '../config/prisma';
import { env } from '../config/env';
import { HttpError } from '../middleware/errors';
import type { assetImportConfirmationSchema } from '../validators/schemas';
import type { z } from 'zod';

const MAX_ROWS = 500;
const PREVIEW_TOKEN_LIFETIME_MS = 30 * 60 * 1000;

type UploadedSpreadsheet = {
  buffer: Buffer;
  originalname: string;
};

type ImportedRow = {
  rowNumber: number;
  item: string;
  description: string;
  quantityRaw: string;
  quantity: number | null;
  categoryRaw: string;
  category: AssetCategory | null;
  assetTag: string;
  warnings: string[];
  errors: string[];
  warningsApproved: false;
  excluded: false;
};

type Confirmation = z.infer<typeof assetImportConfirmationSchema>;

const headerAliases: Record<string, string[]> = {
  item: ['item', 'name', 'asset name', 'product'],
  description: ['description', 'details'],
  quantity: ['quantity', 'qty', 'count'],
  category: ['category', 'type', 'asset category']
};

const categoryAliases: Record<string, AssetCategory> = {
  COMPUTING: AssetCategory.COMPUTING_PERIPHERALS,
  COMPUTERS: AssetCategory.COMPUTING_PERIPHERALS,
  COMPUTER_PERIPHERALS: AssetCategory.COMPUTING_PERIPHERALS,
  NETWORKING: AssetCategory.NETWORKING_INFRASTRUCTURE,
  NETWORK_INFRASTRUCTURE: AssetCategory.NETWORKING_INFRASTRUCTURE,
  IOT: AssetCategory.IOT_PROTOTYPING,
  PROTOTYPING: AssetCategory.IOT_PROTOTYPING,
  AV: AssetCategory.AV_PRESENTATION,
  AUDIO_VISUAL: AssetCategory.AV_PRESENTATION,
  OFFICE: AssetCategory.OFFICE_SUPPLIES,
  OFFICE_SUPPLIES: AssetCategory.OFFICE_SUPPLIES
};

function normalizeHeader(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ');
}

function cellText(row: ExcelJS.Row, column: number): string {
  const cell = row.getCell(column);
  const value = cell.value;
  if (value && typeof value === 'object' && ('formula' in value || 'sharedFormula' in value)) return '';
  return cell.text.trim();
}

function assetTagFor(fileDigest: string, rowNumber: number): string {
  const suffix = createHash('sha256').update(`${fileDigest}:${rowNumber}`).digest('hex').slice(0, 10).toUpperCase();
  return `JHUB-IMPORT-${suffix}`;
}

function makePreviewToken(userId: string, digest: string): string {
  const payload = Buffer.from(`${userId}\n${digest}\n${Date.now() + PREVIEW_TOKEN_LIFETIME_MS}`).toString('base64url');
  const signature = createHmac('sha256', env.JWT_SECRET).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

function validatePreviewToken(token: string, userId: string, digest: string): void {
  const [payload, signature, extra] = token.split('.');
  if (!payload || !signature || extra) throw new HttpError(422, 'INVALID_IMPORT_PREVIEW', 'Preview the same spreadsheet again before importing.');
  const expected = createHmac('sha256', env.JWT_SECRET).update(payload).digest();
  let actual: Buffer;
  try {
    actual = Buffer.from(signature, 'base64url');
  } catch {
    throw new HttpError(422, 'INVALID_IMPORT_PREVIEW', 'Preview the same spreadsheet again before importing.');
  }
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw new HttpError(422, 'INVALID_IMPORT_PREVIEW', 'Preview the same spreadsheet again before importing.');
  }
  const [tokenUserId, tokenDigest, expiresAt] = Buffer.from(payload, 'base64url').toString().split('\n');
  if (tokenUserId !== userId || tokenDigest !== digest || !expiresAt || Number(expiresAt) <= Date.now()) {
    throw new HttpError(422, 'INVALID_IMPORT_PREVIEW', 'Preview the same spreadsheet again before importing.');
  }
}

async function loadWorksheet(file: UploadedSpreadsheet): Promise<ExcelJS.Worksheet> {
  const extension = extname(file.originalname).toLowerCase();
  const workbook = new ExcelJS.Workbook();
  try {
    if (extension === '.csv') {
      await workbook.csv.read(Readable.from([file.buffer]));
    } else if (extension === '.xlsx') {
      await workbook.xlsx.load(Uint8Array.from(file.buffer).buffer);
    } else {
      throw new HttpError(415, 'INVALID_IMPORT_TYPE', 'Choose a .csv or .xlsx file.');
    }
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(422, 'INVALID_IMPORT_FILE', 'The spreadsheet could not be read. Check the file format and try again.');
  }

  const worksheet = workbook.worksheets.find(sheet => sheet.rowCount > 0);
  if (!worksheet) throw new HttpError(422, 'EMPTY_IMPORT_FILE', 'The spreadsheet does not contain any rows.');
  return worksheet;
}

function mapCategory(raw: string): AssetCategory | null {
  const normalized = raw.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '');
  if (Object.values(AssetCategory).includes(normalized as AssetCategory)) return normalized as AssetCategory;
  return categoryAliases[normalized] ?? null;
}

async function readRows(file: UploadedSpreadsheet): Promise<{ rows: ImportedRow[]; sheetName: string; digest: string }> {
  const worksheet = await loadWorksheet(file);
  const digest = createHash('sha256').update(file.buffer).digest('hex');
  let headerRow = 0;
  const columns: Partial<Record<keyof typeof headerAliases, number>> = {};

  worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (headerRow) return;
    const rowColumns: Partial<Record<keyof typeof headerAliases, number>> = {};
    for (let column = 1; column <= row.cellCount; column += 1) {
      const heading = normalizeHeader(cellText(row, column));
      for (const [field, aliases] of Object.entries(headerAliases)) {
        if (aliases.includes(heading)) rowColumns[field as keyof typeof headerAliases] = column;
      }
    }
    if (Object.keys(rowColumns).length === Object.keys(headerAliases).length) {
      Object.assign(columns, rowColumns);
      headerRow = rowNumber;
    }
  });

  if (!headerRow || Object.keys(columns).length !== Object.keys(headerAliases).length) {
    throw new HttpError(422, 'INVALID_IMPORT_HEADERS', 'Include Item, Description, Quantity, and Category column headers.');
  }

  const rows: ImportedRow[] = [];
  worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber <= headerRow) return;
    const item = cellText(row, columns.item!);
    const description = cellText(row, columns.description!);
    const quantityRaw = cellText(row, columns.quantity!);
    const categoryRaw = cellText(row, columns.category!);
    if (!item && !description && !quantityRaw && !categoryRaw) return;

    const quantityValue = quantityRaw.trim() ? Number(quantityRaw) : null;
    const quantity = quantityValue !== null && Number.isInteger(quantityValue) && quantityValue >= 1 && quantityValue <= 100000
      ? quantityValue
      : null;
    const errors: string[] = [];
    if (!item) errors.push('Item name is required.');
    if (item.length > 120) errors.push('Item name must be 120 characters or fewer.');
    if (!description) errors.push('Description is required.');
    if (description.length > 500) errors.push('Description must be 500 characters or fewer.');
    if (quantity === null) errors.push('Enter a positive whole-number quantity up to 100,000.');
    const category = mapCategory(categoryRaw);
    if (!category) errors.push('Choose a supported category.');
    rows.push({
      rowNumber,
      item,
      description,
      quantityRaw,
      quantity,
      categoryRaw,
      category,
      assetTag: assetTagFor(digest, rowNumber),
      warnings: [],
      errors,
      warningsApproved: false,
      excluded: false
    });
  });

  if (!rows.length) throw new HttpError(422, 'EMPTY_IMPORT_FILE', 'The spreadsheet does not contain any populated asset rows.');
  if (rows.length > MAX_ROWS) throw new HttpError(422, 'IMPORT_ROW_LIMIT', `Import no more than ${MAX_ROWS} asset rows at a time.`);
  return { rows, sheetName: worksheet.name, digest };
}

async function addDuplicateWarnings(rows: ImportedRow[]): Promise<void> {
  const names = rows.map(row => row.item.trim()).filter(Boolean);
  const tags = rows.map(row => row.assetTag);
  const existing = await prisma.asset.findMany({
    where: {
      OR: [
        ...(names.length ? [{ name: { in: names, mode: 'insensitive' as const } }] : []),
        ...(tags.length ? [{ assetTag: { in: tags } }] : [])
      ]
    },
    select: { name: true, assetTag: true }
  });
  const existingNames = new Set(existing.map(asset => asset.name.toLowerCase()));
  const existingTags = new Set(existing.map(asset => asset.assetTag.toLowerCase()));
  const nameCounts = new Map<string, number>();
  for (const row of rows) {
    const normalizedName = row.item.trim().toLowerCase();
    if (normalizedName) nameCounts.set(normalizedName, (nameCounts.get(normalizedName) ?? 0) + 1);
  }
  for (const row of rows) {
    const normalizedName = row.item.trim().toLowerCase();
    if (existingNames.has(normalizedName) || existingTags.has(row.assetTag.toLowerCase())) {
      row.warnings.push('A matching asset already exists in the catalogue.');
    }
    if (normalizedName && (nameCounts.get(normalizedName) ?? 0) > 1) {
      row.warnings.push('Another spreadsheet row uses the same item name.');
    }
  }
}

export async function previewAssetImport(file: UploadedSpreadsheet, userId: string) {
  const { rows, sheetName, digest } = await readRows(file);
  await addDuplicateWarnings(rows);
  const categoryMappings: Record<string, number> = {};
  for (const row of rows) {
    const key = row.categoryRaw || '(blank)';
    categoryMappings[key] = (categoryMappings[key] ?? 0) + 1;
  }
  return {
    fileName: basename(file.originalname).slice(0, 255),
    sheetName,
    previewToken: makePreviewToken(userId, digest),
    totalPopulatedRows: rows.length,
    validRowsReady: rows.filter(row => !row.errors.length && !row.warnings.length).length,
    rowsRequiringCorrection: rows.filter(row => row.errors.length).length,
    rowsWithWarnings: rows.filter(row => row.warnings.length).length,
    duplicatesOrPotentialDuplicates: rows.filter(row => row.warnings.length).length,
    missingQuantities: rows.filter(row => !row.quantity).length,
    missingDescriptions: rows.filter(row => !row.description.trim()).length,
    categoryMappings,
    rows
  };
}

export async function confirmAssetImport(file: UploadedSpreadsheet, userId: string, confirmation: Confirmation) {
  if (!confirmation.approveZeroPrice) throw new HttpError(422, 'ZERO_PRICE_NOT_APPROVED', 'Approve zero-price imports before continuing.');
  const { rows: previewRows, digest } = await readRows(file);
  validatePreviewToken(confirmation.previewToken, userId, digest);
  await addDuplicateWarnings(previewRows);

  const previewByNumber = new Map(previewRows.map(row => [row.rowNumber, row]));
  const submittedRowNumbers = new Set<number>();
  for (const row of confirmation.rows) {
    if (submittedRowNumbers.has(row.rowNumber)) throw new HttpError(422, 'DUPLICATE_IMPORT_ROW', 'Each spreadsheet row can only be imported once.');
    submittedRowNumbers.add(row.rowNumber);
    if (!previewByNumber.has(row.rowNumber)) throw new HttpError(422, 'INVALID_IMPORT_ROW', 'A submitted row does not match the previewed spreadsheet.');
  }

  const failedRows: Array<{ rowNumber: number; errors: string[] }> = [];
  let imported = 0;
  let alreadyImported = 0;
  const rowsToImport: Array<{ row: Confirmation['rows'][number]; assetTag: string }> = [];
  const nameCounts = new Map<string, number>();
  for (const row of confirmation.rows) {
    const normalizedName = row.name.toLowerCase();
    nameCounts.set(normalizedName, (nameCounts.get(normalizedName) ?? 0) + 1);
  }
  for (const row of confirmation.rows) {
    const assetTag = assetTagFor(digest, row.rowNumber);
    const original = previewByNumber.get(row.rowNumber)!;
    if (
      row.name.trim() !== original.item.trim() ||
      row.description.trim() !== original.description.trim() ||
      row.quantity !== original.quantity ||
      row.category !== original.category
    ) {
      throw new HttpError(422, 'IMPORT_ROW_MISMATCH', 'Submitted asset details must match the spreadsheet preview.');
    }
    if (original.errors.length) {
      failedRows.push({ rowNumber: row.rowNumber, errors: original.errors });
      continue;
    }
    const nameWarning = original.warnings.length > 0 || (nameCounts.get(row.name.toLowerCase()) ?? 0) > 1;
    if (nameWarning && !row.warningsApproved) {
      failedRows.push({ rowNumber: row.rowNumber, errors: ['Acknowledge the duplicate warning before importing this row.'] });
      continue;
    }
    rowsToImport.push({ row, assetTag });
  }

  const tags = rowsToImport.map(item => item.assetTag);
  const existingTags = tags.length
    ? await prisma.asset.findMany({ where: { assetTag: { in: tags } }, select: { assetTag: true } })
    : [];
  const existingTagSet = new Set(existingTags.map(asset => asset.assetTag.toLowerCase()));
  const pendingRows = rowsToImport.filter(({ assetTag }) => {
    if (!existingTagSet.has(assetTag.toLowerCase())) return true;
    alreadyImported += 1;
    return false;
  });

  for (const { row, assetTag } of pendingRows) {
    try {
      await prisma.$transaction(async tx => {
        const asset = await tx.asset.create({
          data: {
            assetTag,
            name: row.name,
            category: row.category,
            description: row.description,
            totalQuantity: row.quantity,
            availableQty: row.quantity,
            price: 0,
            specifications: {}
          }
        });
        await tx.auditLog.create({
          data: {
            actorId: userId,
            action: 'ASSET_IMPORTED',
            entityType: 'Asset',
            entityId: asset.id,
            metadata: { assetTag, sourceRow: row.rowNumber } satisfies Prisma.InputJsonObject
          }
        });
      });
      imported += 1;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        alreadyImported += 1;
        continue;
      }
      throw error;
    }
  }

  const skipped = Math.max(0, previewRows.length - confirmation.rows.length);
  return { imported, skipped, alreadyImported, failed: failedRows.length, failedRows };
}
