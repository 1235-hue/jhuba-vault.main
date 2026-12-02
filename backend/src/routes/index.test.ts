import { describe, expect, it } from 'vitest';
import {
  adminRequestQuery,
  adminSearchQuery,
  assetAvailabilitySchema,
  assetSchema,
  innovationSupportQuery,
  requestSchema,
  supportReplySchema,
  supportRequestSchema,
  supportProjectSchema,
  statusQuery
} from '../validators/schemas';

describe('request validation', () => {
  it('validates support request submission fields', () => {
    expect(supportRequestSchema.safeParse({
      category: 'TECHNICAL_DEVELOPMENT',
      title: 'Fix API',
      description: 'The support endpoint does not return a successful response.',
      projectId: 'project-1'
    }).success).toBe(true);

    expect(supportRequestSchema.safeParse({
      category: 'TECHNICAL_DEVELOPMENT',
      title: 'Fix',
      description: 'Too short',
      projectId: ''
    }).success).toBe(false);
  });

  it('validates support projects and replies', () => {
    expect(supportProjectSchema.safeParse({ name: 'Smart irrigation' }).success).toBe(true);
    expect(supportProjectSchema.safeParse({ name: 'A' }).success).toBe(false);
    expect(supportReplySchema.safeParse({ message: 'Please provide logs', internalOnly: false }).success).toBe(true);
    expect(supportReplySchema.safeParse({ message: '', internalOnly: false }).success).toBe(false);
  });

  it('requires an explicit availability setting for asset toggles', () => {
    expect(assetAvailabilitySchema.safeParse({ available: true }).success).toBe(true);
    expect(assetAvailabilitySchema.safeParse({ available: 'true' }).success).toBe(false);
  });

  it('requires at least one requested item', () => {
    const result = requestSchema.safeParse({
      projectName: 'Test',
      projectAbstract: 'A valid project abstract',
      loanDays: 7,
      startDate: '2026-09-28',
      items: [],
      teamMembers: []
    });
    expect(result.success).toBe(false);
  });

  it('accepts a valid request shape', () => {
    const result = requestSchema.safeParse({
      projectName: 'Test',
      projectAbstract: 'A valid project abstract',
      loanDays: 7,
      startDate: '2026-09-28',
      items: [
        {
          assetId: '00000000-0000-4000-8000-000000000001',
          quantity: 1
        }
      ],
      teamMembers: []
    });
    expect(result.success).toBe(true);
  });

  it('rejects invalid asset price and inventory values', () => {
    const result = assetSchema.safeParse({
      assetTag: 'JHUB-001',
      name: 'Test asset',
      category: 'FURNITURE',
      description: 'A test asset',
      price: -1,
      totalQuantity: 2,
      availableQty: 3,
      specifications: {}
    });

    expect(result.success).toBe(false);
  });

  it('accepts valid admin request date filters', () => {
    expect(
      adminRequestQuery.safeParse({
        dateFrom: '2026-04-01',
        dateTo: '2026-04-30'
      }).success
    ).toBe(true);
  });

  it('rejects an inverted admin request date range', () => {
    expect(
      adminRequestQuery.safeParse({
        dateFrom: '2026-04-30',
        dateTo: '2026-04-01'
      }).success
    ).toBe(false);
  });
});

describe('admin search validation', () => {
  it('requires a trimmed query of at least two characters', () => {
    expect(adminSearchQuery.safeParse({ q: ' a ' }).success).toBe(false);

    expect(
      adminSearchQuery.safeParse({ q: '  asset  ' })
    ).toMatchObject({
      success: true,
      data: { q: 'asset' }
    });
  });

  describe('innovation support filtering', () => {
    it('accepts a single date boundary and validated enum filters', () => {
      expect(innovationSupportQuery.safeParse({
        dateFrom: '2026-04-01',
        status: 'UNDER_REVIEW',
        category: 'TECHNICAL_DEVELOPMENT'
      })).toMatchObject({
        success: true,
        data: {
          dateFrom: '2026-04-01',
          status: 'UNDER_REVIEW',
          category: 'TECHNICAL_DEVELOPMENT'
        }
      });
    });

    it('rejects invalid filters and inverted date ranges instead of silently ignoring them', () => {
      expect(innovationSupportQuery.safeParse({ status: 'UNKNOWN' }).success).toBe(false);
      expect(innovationSupportQuery.safeParse({
        dateFrom: '2026-04-30',
        dateTo: '2026-04-01'
      }).success).toBe(false);
    });
  });

  describe('request status and pagination validation', () => {
    it('uses the first page and default page size when omitted', () => {
      expect(statusQuery.parse({})).toEqual({
        page: 1,
        limit: 20
      });
    });

    it('accepts valid request statuses and bounded pagination', () => {
      expect(statusQuery.safeParse({
        status: 'PENDING',
        page: '2',
        limit: '50'
      })).toMatchObject({
        success: true,
        data: {
          status: 'PENDING',
          page: 2,
          limit: 50
        }
      });
    });

    it('rejects invalid statuses and pagination outside the supported range', () => {
      expect(statusQuery.safeParse({ status: 'ACTIVE' }).success).toBe(false);
      expect(statusQuery.safeParse({ page: '0' }).success).toBe(false);
      expect(statusQuery.safeParse({ limit: '101' }).success).toBe(false);
    });
  });

});