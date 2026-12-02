import { Router, Request, Response, NextFunction, RequestHandler } from 'express';
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcrypt';
import multer from 'multer';
import { CommentVisibility, InnovationRequestCategory, InnovationRequestPriority, InnovationRequestStatus, Prisma, RequestStatus, Role, SupportProjectStatus, SupportStatus, SupportUpdateKind, SupportUpdateVisibility } from '@prisma/client';
import { prisma, withDatabaseTimeout } from '../config/prisma';
import { HttpError } from '../middleware/errors';
import { requireAuth, requireRole } from '../middleware/auth';
import { adminRequestQuery, adminRequestSchema, adminSearchQuery, assetAvailabilitySchema, assetImportConfirmationSchema, assetSchema, innovationSupportQuery, kenyanPhoneNumberSchema, loginSchema, registerSchema, rejectSchema, requestSchema, statusQuery, supportAdminQuery, supportProjectSchema, supportReplySchema, supportRequestSchema, supportStatusSchema } from '../validators/schemas';
import { signToken } from '../utils/jwt';
import { audit } from '../services/audit.service';
import { sendApprovalEmail } from '../services/mail.service';
import { markOverdueRequests } from '../services/overdue.service';
import { deleteImage, uploadImage } from '../services/media.service';
import { isSupportedImageFile } from '../services/image-validation';
import { assertAssetInventoryUpdate, listAssets } from '../services/asset.service';
import { confirmAssetImport, previewAssetImport } from '../services/asset-import.service';
import { createRequestForInnovator, getRequestById, getRequestForInnovator, listInnovatorRequests } from '../services/request.service';
import assistantRouter from './ai.routes';

const router = Router();
router.use('/ai', assistantRouter);
const routeId = (req: Request): string => { const value = req.params.id; return Array.isArray(value) ? value[0] : value; };
const admin = [requireAuth, requireRole(Role.ADMIN)];
const innovator = [requireAuth, requireRole(Role.INNOVATOR)];
const publicUser = (user: { passwordHash: string } & Record<string, unknown>) => { const { passwordHash: _passwordHash, ...safe } = user; return safe; };
const publicAsset = <T extends { imagePublicId?: string | null }>(asset: T): Omit<T, 'imagePublicId'> => { const { imagePublicId: _imagePublicId, ...safe } = asset; return safe; };

const supportTransitionAllowed: Record<InnovationRequestStatus, InnovationRequestStatus[]> = {
  SUBMITTED: [InnovationRequestStatus.UNDER_REVIEW],
  UNDER_REVIEW: [InnovationRequestStatus.NEEDS_INFO, InnovationRequestStatus.DECLINED, InnovationRequestStatus.DEFERRED, InnovationRequestStatus.APPROVED],
  NEEDS_INFO: [InnovationRequestStatus.UNDER_REVIEW],
  APPROVED: [InnovationRequestStatus.ASSIGNED],
  ASSIGNED: [InnovationRequestStatus.IN_PROGRESS],
  IN_PROGRESS: [InnovationRequestStatus.COMPLETED],
  COMPLETED: [InnovationRequestStatus.CLOSED],
  CLOSED: [],
  DEFERRED: [InnovationRequestStatus.UNDER_REVIEW],
  DECLINED: [InnovationRequestStatus.CLOSED]
};

async function nextSupportReference(prismaDb: Prisma.TransactionClient | typeof prisma): Promise<string> {
  const year = new Date().getFullYear();
  const count = await prismaDb.innovationSupportRequest.count({ where: { referenceCode: { startsWith: `ISH-${year}-` } } });
  return `ISH-${year}-${String(count + 1).padStart(4, '0')}`;
}

const safeEvidenceLinks = (value: unknown): string[] => Array.isArray(value)
  ? value.filter((item): item is string => typeof item === 'string' && /^https?:\/\//i.test(item.trim())).map(item => item.trim()).slice(0, 20)
  : [];

const includeRequest = { innovator: { select: { id: true, fullName: true, email: true, phoneNumber: true, identificationId: true, department: true, role: true } }, teamMembers: true, requestItems: { include: { asset: true } } } as const satisfies Prisma.AssetRequestInclude;
const includeSupportRequest = {
  project: { select: { id: true, name: true } },
  requester: { select: { id: true, fullName: true, email: true, role: true } },
  assignedTo: { select: { id: true, fullName: true, email: true } },
  updates: { include: { author: { select: { id: true, fullName: true, role: true } } }, orderBy: { createdAt: 'asc' as const } },
  feedback: true
} satisfies Prisma.SupportRequestInclude;

const supportTransitions: Record<SupportStatus, SupportStatus[]> = {
  [SupportStatus.SUBMITTED]: [SupportStatus.UNDER_REVIEW, SupportStatus.NEEDS_INFORMATION, SupportStatus.APPROVED, SupportStatus.DECLINED, SupportStatus.DEFERRED],
  [SupportStatus.UNDER_REVIEW]: [SupportStatus.NEEDS_INFORMATION, SupportStatus.APPROVED, SupportStatus.DECLINED, SupportStatus.DEFERRED],
  [SupportStatus.NEEDS_INFORMATION]: [SupportStatus.UNDER_REVIEW, SupportStatus.APPROVED, SupportStatus.DECLINED, SupportStatus.DEFERRED],
  [SupportStatus.APPROVED]: [SupportStatus.ASSIGNED, SupportStatus.IN_PROGRESS, SupportStatus.COMPLETED],
  [SupportStatus.DEFERRED]: [SupportStatus.UNDER_REVIEW],
  [SupportStatus.ASSIGNED]: [SupportStatus.IN_PROGRESS, SupportStatus.COMPLETED],
  [SupportStatus.IN_PROGRESS]: [SupportStatus.NEEDS_INFORMATION, SupportStatus.COMPLETED],
  [SupportStatus.COMPLETED]: [SupportStatus.CLOSED],
  [SupportStatus.DECLINED]: [SupportStatus.CLOSED],
  [SupportStatus.CLOSED]: []
};

function visibleSupportRequest<T extends { updates: Array<{ visibility: SupportUpdateVisibility }> }>(request: T, isAdmin: boolean) {
  return { ...request, updates: request.updates.filter(update => isAdmin || update.visibility !== SupportUpdateVisibility.INTERNAL) };
}

router.get('/health', async (_req, res) => { try { await withDatabaseTimeout(prisma.$queryRaw`SELECT 1`); res.json({ success: true, data: { status: 'ok', service: 'jhub-africa-vault-api' } }); } catch (error) { console.error('Database health check failed', error); res.status(503).json({ success: false, message: 'Unable to load inventory. Please try again.', error: 'DATABASE_UNAVAILABLE' }); } });

router.post('/auth/register', async (req, res) => { const input = registerSchema.parse(req.body); const { password: _password, ...profile } = input; const passwordHash = await bcrypt.hash(input.password, 12); try { const user = await prisma.user.create({ data: { ...profile, passwordHash }, select: { id: true, fullName: true, email: true, phoneNumber: true, identificationId: true, department: true, bio: true, githubUrl: true, avatarUrl: true, role: true, createdAt: true, updatedAt: true } }); res.status(201).json({ success: true, data: { user, token: signToken(user.id, user.role) } }); } catch (error) { if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new HttpError(409, 'DUPLICATE_USER', 'Email or identification number already exists'); throw error; } });
router.post('/auth/login', async (req, res) => { const input = loginSchema.parse(req.body); const user = await prisma.user.findUnique({ where: { email: input.email } }); if (!user || !(await bcrypt.compare(input.password, user.passwordHash))) throw new HttpError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect'); res.json({ success: true, data: { user: publicUser(user), token: signToken(user.id, user.role) } }); });
router.get('/auth/me', requireAuth, async (req, res) => { const user = await prisma.user.findUnique({ where: { id: req.auth!.userId } }); if (!user) throw new HttpError(404, 'USER_NOT_FOUND', 'User not found'); res.json({ success: true, data: publicUser(user) }); });

router.get('/users/me', requireAuth, async (req, res) => { const user = await prisma.user.findUnique({ where: { id: req.auth!.userId } }); if (!user) throw new HttpError(404, 'USER_NOT_FOUND', 'User not found'); res.json({ success: true, data: publicUser(user) }); });
router.patch('/users/me', requireAuth, async (req, res) => { const body = req.body as Record<string, unknown>; const allowed = ['fullName', 'phoneNumber', 'identificationId', 'department', 'bio', 'githubUrl', 'avatarUrl']; const data = Object.fromEntries(Object.entries(body).filter(([key]) => allowed.includes(key))); if (body.phoneNumber !== undefined) data.phoneNumber = kenyanPhoneNumberSchema.parse(body.phoneNumber); try { const user = await prisma.user.update({ where: { id: req.auth!.userId }, data }); res.json({ success: true, data: publicUser(user) }); } catch (error) { if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new HttpError(409, 'DUPLICATE_IDENTIFICATION', 'Identification number already exists'); throw error; } });

router.get('/assets', async (req, res) => { const search = typeof req.query.search === 'string' ? req.query.search : undefined; const category = typeof req.query.category === 'string' ? req.query.category : undefined; const availability = typeof req.query.availability === 'string' ? req.query.availability : undefined; const assets = await listAssets({ search, category, availability }); res.json({ success: true, data: assets.map(asset => publicAsset(asset)) }); });
router.get('/assets/:id', async (req, res) => { const asset = await prisma.asset.findUnique({ where: { id: req.params.id } }); if (!asset) throw new HttpError(404, 'ASSET_NOT_FOUND', 'Asset not found'); res.json({ success: true, data: publicAsset(asset) }); });
router.post('/assets', ...admin, async (req, res) => { const input = assetSchema.parse(req.body); const asset = await prisma.asset.create({ data: input }); await audit(prisma, req.auth!.userId, 'ASSET_CREATED', 'Asset', asset.id, { assetTag: asset.assetTag }); res.status(201).json({ success: true, data: asset }); });
const assetImportUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (!/\.(csv|xlsx)$/i.test(file.originalname)) {
      cb(new HttpError(415, 'INVALID_IMPORT_TYPE', 'Choose a .csv or .xlsx file.'));
      return;
    }
    cb(null, true);
  }
}).single('file');
const parseAssetImportUpload: RequestHandler = (req, res, next) => {
  assetImportUpload(req, res, error => {
    if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
      next(new HttpError(413, 'IMPORT_FILE_TOO_LARGE', 'Choose a spreadsheet smaller than 10 MB.'));
      return;
    }
    if (error instanceof multer.MulterError) {
      next(new HttpError(400, 'INVALID_IMPORT_UPLOAD', 'Upload one spreadsheet using the file field.'));
      return;
    }
    next(error);
  });
};
router.post('/assets/import/preview', ...admin, parseAssetImportUpload, async (req, res) => {
  if (!req.file) throw new HttpError(400, 'IMPORT_FILE_REQUIRED', 'A spreadsheet file is required.');
  const data = await previewAssetImport(req.file, req.auth!.userId);
  res.json({ success: true, data });
});
router.post('/assets/import/confirm', ...admin, parseAssetImportUpload, async (req, res) => {
  if (!req.file) throw new HttpError(400, 'IMPORT_FILE_REQUIRED', 'A spreadsheet file is required.');
  if (typeof req.body.confirmation !== 'string') throw new HttpError(422, 'INVALID_IMPORT_CONFIRMATION', 'Import confirmation details are required.');
  let confirmationBody: unknown;
  try {
    confirmationBody = JSON.parse(req.body.confirmation);
  } catch {
    throw new HttpError(422, 'INVALID_IMPORT_CONFIRMATION', 'Import confirmation details must be valid JSON.');
  }
  const confirmation = assetImportConfirmationSchema.parse(confirmationBody);
  const data = await confirmAssetImport(req.file, req.auth!.userId, confirmation);
  res.json({ success: true, data });
});
router.patch('/assets/:id', ...admin, async (req, res) => {
  const id = routeId(req);
  const input = assetSchema.partial().parse(req.body);
  const asset = await prisma.$transaction(async tx => {
    const current = await tx.asset.findUnique({ where: { id } });
    if (!current) throw new HttpError(404, 'ASSET_NOT_FOUND', 'Asset not found');
    const held = await tx.requestItem.aggregate({
      where: {
        assetId: id,
        request: { status: { in: [RequestStatus.APPROVED, RequestStatus.CHECKED_OUT, RequestStatus.OVERDUE] } }
      },
      _sum: { quantity: true }
    });
    assertAssetInventoryUpdate(current, input, held._sum.quantity ?? 0);
    const updated = await tx.asset.updateMany({
      where: { id, totalQuantity: current.totalQuantity, availableQty: current.availableQty },
      data: input
    });
    if (!updated.count) throw new HttpError(409, 'INVENTORY_CHANGED', 'Inventory changed while this asset was being updated. Refresh and try again.');
    const saved = await tx.asset.findUniqueOrThrow({ where: { id } });
    await audit(tx, req.auth!.userId, 'ASSET_UPDATED', 'Asset', saved.id, input as Prisma.InputJsonValue);
    return saved;
  });
  res.json({ success: true, data: asset });
});
router.patch('/assets/:id/availability', ...admin, async (req, res) => {
  const available = assetAvailabilitySchema.parse(req.body).available;
  const id = routeId(req);
  const asset = await prisma.$transaction(async tx => {
    const current = await tx.asset.findUnique({ where: { id } });
    if (!current) throw new HttpError(404, 'ASSET_NOT_FOUND', 'Asset not found');
    const held = await tx.requestItem.aggregate({
      where: {
        assetId: id,
        request: { status: { in: [RequestStatus.APPROVED, RequestStatus.CHECKED_OUT, RequestStatus.OVERDUE] } }
      },
      _sum: { quantity: true }
    });
    const heldQuantity = held._sum.quantity ?? 0;
    const availableQty = available ? current.totalQuantity - heldQuantity : 0;
    if (availableQty < 0) throw new HttpError(409, 'INVALID_INVENTORY', 'Allocated inventory exceeds the asset total');
    const updated = await tx.asset.updateMany({
      where: { id, totalQuantity: current.totalQuantity, availableQty: current.availableQty },
      data: { availableQty }
    });
    if (!updated.count) throw new HttpError(409, 'INVENTORY_CHANGED', 'Inventory changed while this asset was being updated. Refresh and try again.');
    const saved = await tx.asset.findUniqueOrThrow({ where: { id } });
    await audit(tx, req.auth!.userId, available ? 'ASSET_MARKED_AVAILABLE' : 'ASSET_MARKED_UNAVAILABLE', 'Asset', id, { availableQty });
    return saved;
  });
  res.json({ success: true, data: asset });
});
router.delete('/assets/:id', ...admin, async (req, res) => { const count = await prisma.requestItem.count({ where: { assetId: req.params.id } }); if (count) throw new HttpError(409, 'ASSET_HAS_HISTORY', 'Asset cannot be deleted because it has request history'); await prisma.asset.delete({ where: { id: req.params.id } }); await audit(prisma, req.auth!.userId, 'ASSET_DELETED', 'Asset', req.params.id); res.status(204).send(); });

router.post('/requests', ...innovator, async (req, res) => {
  const created = await createRequestForInnovator(requestSchema.parse(req.body), req.auth!.userId);
  res.status(201).json({ success: true, data: created });
});
router.post('/admin/requests', ...admin, async (req, res) => {
  const input = adminRequestSchema.parse(req.body);
  const created = await createRequestForInnovator(input, input.innovatorId, req.auth!.userId);
  res.status(201).json({ success: true, data: created });
});
router.get('/requests', ...innovator, async (req, res) => {
  const query = statusQuery.parse(req.query);
  const { items, total } = await listInnovatorRequests(req.auth!.userId, query);
  res.json({
    success: true,
    data: {
      items,
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit)
    }
  });
});
router.get('/requests/:id', requireAuth, async (req, res) => { const request = req.auth!.role === Role.ADMIN ? await getRequestById(req.params.id) : await getRequestForInnovator(req.params.id, req.auth!.userId); if (!request) throw new HttpError(404, 'REQUEST_NOT_FOUND', 'Request not found'); res.json({ success: true, data: request }); });

router.get('/admin/requests', ...admin, async (req, res) => {
  const query = adminRequestQuery.parse(req.query);
  await markOverdueRequests();
  const search = query.search;
  const requestIdSearch = search?.replace(/^REQ[-\s]*/i, '');
  const searchConditions: Prisma.AssetRequestWhereInput[] = search ? [
    { projectName: { contains: search, mode: 'insensitive' } },
    { projectAbstract: { contains: search, mode: 'insensitive' } },
    { innovator: { fullName: { contains: search, mode: 'insensitive' } } },
    { innovator: { identificationId: { contains: search, mode: 'insensitive' } } },
    { id: { contains: search, mode: 'insensitive' } },
    ...(requestIdSearch && requestIdSearch !== search ? [{ id: { endsWith: requestIdSearch, mode: 'insensitive' as const } }] : [])
  ] : [];
  const dateFrom = query.dateFrom ? new Date(`${query.dateFrom}T00:00:00.000Z`) : undefined;
  const dateToExclusive = query.dateTo ? new Date(`${query.dateTo}T00:00:00.000Z`) : undefined;
  dateToExclusive?.setUTCDate(dateToExclusive.getUTCDate() + 1);
  const where: Prisma.AssetRequestWhereInput = {
    ...(query.status ? { status: query.status } : {}),
    ...(dateFrom || dateToExclusive ? {
      createdAt: {
        ...(dateFrom ? { gte: dateFrom } : {}),
        ...(dateToExclusive ? { lt: dateToExclusive } : {})
      }
    } : {}),
    ...(search ? { OR: searchConditions } : {})
  };
  const [items, total, pending, approved, rejected, checkedOut, returned, overdue] = await prisma.$transaction([
    prisma.assetRequest.findMany({
      where,
      include: includeRequest,
      orderBy: { createdAt: 'desc' },
      skip: (query.page - 1) * query.limit,
      take: query.limit
    }),
    prisma.assetRequest.count({ where }),
    prisma.assetRequest.count({ where: { status: RequestStatus.PENDING } }),
    prisma.assetRequest.count({ where: { status: RequestStatus.APPROVED } }),
    prisma.assetRequest.count({ where: { status: RequestStatus.REJECTED } }),
    prisma.assetRequest.count({ where: { status: RequestStatus.CHECKED_OUT } }),
    prisma.assetRequest.count({ where: { status: RequestStatus.RETURNED } }),
    prisma.assetRequest.count({ where: { status: RequestStatus.OVERDUE } })
  ]);
  const statusCounts: Record<RequestStatus, number> = {
    [RequestStatus.PENDING]: pending,
    [RequestStatus.APPROVED]: approved,
    [RequestStatus.REJECTED]: rejected,
    [RequestStatus.CHECKED_OUT]: checkedOut,
    [RequestStatus.RETURNED]: returned,
    [RequestStatus.OVERDUE]: overdue
  };
  res.json({
    success: true,
    data: {
      items,
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
      statusCounts: { ...statusCounts, total: Object.values(statusCounts).reduce((sum, count) => sum + count, 0) }
    }
  });
});
router.patch('/admin/requests/:id/approve', ...admin, async (req, res) => {
  const approved = await prisma.$transaction(async tx => {
    const request = await tx.assetRequest.findUnique({ where: { id: req.params.id }, include: includeRequest });
    if (!request) throw new HttpError(404, 'REQUEST_NOT_FOUND', 'Request not found');
    if (request.status !== RequestStatus.PENDING) throw new HttpError(409, 'INVALID_STATUS', 'Only pending requests can be approved');
    const claimed = await tx.assetRequest.updateMany({
      where: { id: request.id, status: RequestStatus.PENDING },
      data: { status: RequestStatus.APPROVED }
    });
    if (!claimed.count) throw new HttpError(409, 'INVALID_STATUS', 'Only pending requests can be approved');
    for (const item of request.requestItems) {
      const updated = await tx.asset.updateMany({
        where: { id: item.assetId, availableQty: { gte: item.quantity } },
        data: { availableQty: { decrement: item.quantity } }
      });
      if (updated.count !== 1) throw new HttpError(409, 'INSUFFICIENT_INVENTORY', `Insufficient inventory for asset ${item.assetId}`);
    }
    const result = await tx.assetRequest.findUniqueOrThrow({ where: { id: request.id }, include: includeRequest });
    await audit(tx, req.auth!.userId, 'REQUEST_APPROVED', 'AssetRequest', result.id);
    return result;
  });
  const user = approved.innovator;
  void sendApprovalEmail(user.email, approved.projectName, approved.id).catch(error => console.error('Approval email failed', error));
  res.json({ success: true, data: approved });
});
router.patch('/admin/requests/:id/reject', ...admin, async (req, res) => {
  const input = rejectSchema.parse(req.body);
  const result = await prisma.$transaction(async tx => {
    const request = await tx.assetRequest.findUnique({ where: { id: req.params.id } });
    if (!request) throw new HttpError(404, 'REQUEST_NOT_FOUND', 'Request not found');
    if (request.status !== RequestStatus.PENDING) throw new HttpError(409, 'INVALID_STATUS', 'Only pending requests can be rejected');
    const updated = await tx.assetRequest.updateMany({
      where: { id: request.id, status: RequestStatus.PENDING },
      data: { status: RequestStatus.REJECTED, rejectionReason: input.rejectionReason }
    });
    if (!updated.count) throw new HttpError(409, 'INVALID_STATUS', 'Only pending requests can be rejected');
    const rejected = await tx.assetRequest.findUniqueOrThrow({ where: { id: request.id }, include: includeRequest });
    await audit(tx, req.auth!.userId, 'REQUEST_REJECTED', 'AssetRequest', rejected.id, { rejectionReason: input.rejectionReason });
    return rejected;
  });
  res.json({ success: true, data: result });
});
router.patch('/admin/requests/:id/checkout', ...admin, async (req, res) => { const result = await prisma.assetRequest.updateMany({ where: { id: req.params.id, status: RequestStatus.APPROVED }, data: { status: RequestStatus.CHECKED_OUT } }); if (!result.count) throw new HttpError(409, 'INVALID_STATUS', 'Only approved requests can be checked out'); const request = await prisma.assetRequest.findUnique({ where: { id: req.params.id }, include: includeRequest }); await audit(prisma, req.auth!.userId, 'REQUEST_CHECKED_OUT', 'AssetRequest', req.params.id); res.json({ success: true, data: request }); });
router.patch('/admin/requests/:id/return', ...admin, async (req, res) => {
  const result = await prisma.$transaction(async tx => {
    const request = await tx.assetRequest.findUnique({ where: { id: req.params.id }, include: { requestItems: true } });
    if (!request) throw new HttpError(404, 'REQUEST_NOT_FOUND', 'Request not found');
    if (request.status !== RequestStatus.CHECKED_OUT) throw new HttpError(409, 'INVALID_STATUS', 'Only checked-out requests can be returned');
    const returned = await tx.assetRequest.updateMany({
      where: { id: request.id, status: RequestStatus.CHECKED_OUT },
      data: { status: RequestStatus.RETURNED, actualReturn: new Date() }
    });
    if (!returned.count) throw new HttpError(409, 'INVALID_STATUS', 'Only checked-out requests can be returned');
    for (const item of request.requestItems) {
      const asset = await tx.asset.findUnique({ where: { id: item.assetId } });
      if (!asset) throw new HttpError(404, 'ASSET_NOT_FOUND', 'Requested asset no longer exists');
      const restored = await tx.asset.updateMany({
        where: { id: item.assetId, availableQty: { lte: asset.totalQuantity - item.quantity } },
        data: { availableQty: { increment: item.quantity } }
      });
      if (!restored.count) throw new HttpError(409, 'INVALID_INVENTORY', 'Returned inventory would exceed the asset total');
    }
    const updated = await tx.assetRequest.findUniqueOrThrow({ where: { id: request.id }, include: includeRequest });
    await audit(tx, req.auth!.userId, 'REQUEST_RETURNED', 'AssetRequest', updated.id);
    return updated;
  });
  res.json({ success: true, data: result });
});

router.get('/admin/dashboard', ...admin, async (_req, res) => {
  await markOverdueRequests();
  const sixMonthsAgo = new Date();
  sixMonthsAgo.setDate(1);
  sixMonthsAgo.setHours(0, 0, 0, 0);
  sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 5);
  const [
    assets,
    inventory,
    checkedOutInventory,
    pending,
    approved,
    checkedOut,
    returned,
    overdue,
    users,
    categories,
    requestActivity,
    recentRequests,
    recentActivity
  ] = await prisma.$transaction([
    prisma.asset.count(),
    prisma.asset.aggregate({ _sum: { availableQty: true } }),
    prisma.requestItem.aggregate({
      where: { request: { status: { in: [RequestStatus.CHECKED_OUT, RequestStatus.OVERDUE] } } },
      _sum: { quantity: true }
    }),
    prisma.assetRequest.count({ where: { status: RequestStatus.PENDING } }),
    prisma.assetRequest.count({ where: { status: RequestStatus.APPROVED } }),
    prisma.assetRequest.count({ where: { status: RequestStatus.CHECKED_OUT } }),
    prisma.assetRequest.count({ where: { status: RequestStatus.RETURNED } }),
    prisma.assetRequest.count({ where: { status: RequestStatus.OVERDUE } }),
    prisma.user.count(),
    prisma.asset.groupBy({
      by: ['category'],
      _sum: { totalQuantity: true },
      orderBy: { category: 'asc' }
    }),
    prisma.$queryRaw<Array<{ month: Date; status: RequestStatus; count: bigint }>>`
      SELECT date_trunc('month', "createdAt") AS month, status, COUNT(*) AS count
      FROM "AssetRequest"
      WHERE "createdAt" >= ${sixMonthsAgo}
      GROUP BY month, status
      ORDER BY month ASC
    `,
    prisma.assetRequest.findMany({
      include: includeRequest,
      orderBy: { createdAt: 'desc' },
      take: 5
    }),
    prisma.auditLog.findMany({
      include: { actor: { select: { id: true, fullName: true, email: true } } },
      orderBy: { createdAt: 'desc' },
      take: 8
    })
  ]);
  const activityByMonth = new Map<string, { total: number; pending: number; approved: number; rejected: number; checkedOut: number; returned: number; overdue: number }>();
  for (const entry of requestActivity) {
    const month = entry.month.toISOString().slice(0, 7);
    const values = activityByMonth.get(month) ?? { total: 0, pending: 0, approved: 0, rejected: 0, checkedOut: 0, returned: 0, overdue: 0 };
    const count = Number(entry.count);
    values.total += count;
    if (entry.status === RequestStatus.PENDING) values.pending = count;
    if (entry.status === RequestStatus.APPROVED) values.approved = count;
    if (entry.status === RequestStatus.REJECTED) values.rejected = count;
    if (entry.status === RequestStatus.CHECKED_OUT) values.checkedOut = count;
    if (entry.status === RequestStatus.RETURNED) values.returned = count;
    if (entry.status === RequestStatus.OVERDUE) values.overdue = count;
    activityByMonth.set(month, values);
  }
  res.json({
    success: true,
    data: {
      totalAssets: assets,
      availableInventory: inventory._sum.availableQty ?? 0,
      checkedOutInventory: checkedOutInventory._sum.quantity ?? 0,
      pendingRequests: pending,
      approvedRequests: approved,
      checkedOutRequests: checkedOut,
      returnedRequests: returned,
      overdueRequests: overdue,
      users,
      categoryDistribution: categories.map(item => ({ category: item.category, quantity: item._sum?.totalQuantity ?? 0 })),
      requestActivity: Array.from(activityByMonth, ([month, counts]) => ({ month, ...counts })),
      recentRequests,
      recentActivity
    }
  });
});
router.get('/admin/search', ...admin, async (req, res) => {
  const { q } = adminSearchQuery.parse(req.query);
  const contains = { contains: q, mode: 'insensitive' as const };
  const [assets, requests, users] = await prisma.$transaction([
    prisma.asset.findMany({
      where: { OR: [{ name: contains }, { assetTag: contains }, { description: contains }] },
      select: { id: true, name: true, assetTag: true },
      orderBy: { name: 'asc' },
      take: 5
    }),
    prisma.assetRequest.findMany({
      where: {
        OR: [
          { projectName: contains },
          { projectAbstract: contains },
          { innovator: { fullName: contains } }
        ]
      },
      select: {
        id: true,
        projectName: true,
        status: true,
        innovator: { select: { fullName: true } }
      },
      orderBy: { createdAt: 'desc' },
      take: 5
    }),
    prisma.user.findMany({
      where: { OR: [{ fullName: contains }, { email: contains }] },
      select: { id: true, fullName: true, email: true, role: true },
      orderBy: { fullName: 'asc' },
      take: 5
    })
  ]);
  res.json({
    success: true,
    data: [
      ...assets.map(asset => ({
        type: 'asset',
        id: asset.id,
        label: asset.name,
        detail: asset.assetTag,
        href: `/assets/${asset.id}`
      })),
      ...requests.map(request => ({
        type: 'request',
        id: request.id,
        label: request.projectName,
        detail: `${request.innovator.fullName} · ${request.status}`,
        href: `/app/requests/${request.id}`
      })),
      ...users.map(user => ({
        type: 'user',
        id: user.id,
        label: user.fullName,
        detail: `${user.email} · ${user.role}`,
        href: '/admin/users'
      }))
    ]
  });
});
router.get('/admin/inventory', ...admin, async (_req, res) => { const assets = await prisma.asset.findMany({ orderBy: { assetTag: 'asc' } }); res.json({ success: true, data: assets }); });
router.get('/admin/users', ...admin, async (_req, res) => { const users = await prisma.user.findMany({ select: { id: true, fullName: true, email: true, phoneNumber: true, identificationId: true, department: true, role: true, createdAt: true, updatedAt: true }, orderBy: { createdAt: 'desc' } }); res.json({ success: true, data: users }); });
router.patch('/admin/users/:id', ...admin, async (req, res) => { const data = { fullName: typeof req.body.fullName === 'string' ? req.body.fullName.trim() : undefined, phoneNumber: typeof req.body.phoneNumber === 'string' ? kenyanPhoneNumberSchema.parse(req.body.phoneNumber) : undefined, department: typeof req.body.department === 'string' ? req.body.department.trim() : undefined, role: Object.values(Role).includes(req.body.role) ? req.body.role as Role : undefined }; const user = await prisma.user.update({ where: { id: req.params.id }, data, select: { id: true, fullName: true, email: true, phoneNumber: true, identificationId: true, department: true, role: true, createdAt: true, updatedAt: true } }); await audit(prisma, req.auth!.userId, 'USER_UPDATED', 'User', user.id, { fields: Object.keys(data).filter(key => data[key as keyof typeof data] !== undefined) }); res.json({ success: true, data: user }); });
router.get('/admin/audit', ...admin, async (_req, res) => { const logs = await prisma.auditLog.findMany({ include: { actor: { select: { id: true, fullName: true, email: true } } }, orderBy: { createdAt: 'desc' }, take: 100 }); res.json({ success: true, data: logs }); });

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) {
      cb(new HttpError(415, 'INVALID_IMAGE_TYPE', 'Upload a JPEG, PNG, or WebP image.'));
      return;
    }
    cb(null, true);
  }
});
const validateUploadedImage = (req: Request, _res: Response, next: NextFunction): void => {
  if (!req.file) {
    next(new HttpError(400, 'IMAGE_REQUIRED', 'An image file is required.'));
    return;
  }
  if (!isSupportedImageFile(req.file)) {
    next(new HttpError(415, 'INVALID_IMAGE_TYPE', 'The selected file is not a valid JPEG, PNG, or WebP image.'));
    return;
  }
  next();
};
router.post('/uploads/profile', requireAuth, upload.single('file'), validateUploadedImage, async (req, res) => {
  const current = await prisma.user.findUnique({ where: { id: req.auth!.userId } });
  if (!current) throw new HttpError(404, 'USER_NOT_FOUND', 'User not found.');
  const uploaded = await uploadImage(req.file!.buffer, 'jhub-africa-vault/profiles');
  let user;
  try {
    user = await prisma.user.update({
      where: { id: current.id },
      data: { avatarUrl: uploaded.secureUrl, avatarPublicId: uploaded.publicId }
    });
  } catch (error) {
    void deleteImage(uploaded.publicId).catch(() => console.error('Uncommitted profile image cleanup failed'));
    throw error;
  }
  if (current.avatarPublicId) {
    void deleteImage(current.avatarPublicId).catch(() => console.error('Old profile image cleanup failed'));
  }
  res.json({ success: true, data: { url: uploaded.secureUrl, secureUrl: uploaded.secureUrl, publicId: uploaded.publicId, user: publicUser(user) } });
});
router.post('/uploads/assets/:id/image', ...admin, upload.single('file'), validateUploadedImage, async (req, res) => {
  const current = await prisma.asset.findUnique({ where: { id: routeId(req) } });
  if (!current) throw new HttpError(404, 'ASSET_NOT_FOUND', 'Asset not found');
  const uploaded = await uploadImage(req.file!.buffer, `jhub-africa-vault/assets/${current.id}`);
  let asset;
  try {
    asset = await prisma.asset.update({ where: { id: current.id }, data: { imageUrl: uploaded.secureUrl, imagePublicId: uploaded.publicId } });
  } catch (error) {
    void deleteImage(uploaded.publicId).catch(() => console.error('Uncommitted asset image cleanup failed'));
    throw error;
  }
  await audit(prisma, req.auth!.userId, current.imagePublicId ? 'ASSET_IMAGE_REPLACED' : 'ASSET_IMAGE_UPLOADED', 'Asset', asset.id, { publicId: uploaded.publicId });
  if (current.imagePublicId) void deleteImage(current.imagePublicId).catch(() => console.error('Old asset image cleanup failed'));
  res.json({ success: true, data: { ...publicAsset(asset), secureUrl: uploaded.secureUrl, publicId: uploaded.publicId } });
});
router.delete('/uploads/assets/:id/image', ...admin, async (req, res) => { const asset = await prisma.asset.findUnique({ where: { id: req.params.id } }); if (!asset) throw new HttpError(404, 'ASSET_NOT_FOUND', 'Asset not found'); if (asset.imagePublicId) await deleteImage(asset.imagePublicId); const updated = await prisma.asset.update({ where: { id: asset.id }, data: { imageUrl: null, imagePublicId: null } }); await audit(prisma, req.auth!.userId, 'ASSET_IMAGE_REMOVED', 'Asset', asset.id); res.json({ success: true, data: publicAsset(updated) }); });
router.patch('/admin/requests/:id/items/:itemId', ...admin, async (req, res) => { const quantity = Number(req.body.quantity); if (!Number.isInteger(quantity) || quantity < 1) throw new HttpError(422, 'INVALID_QUANTITY', 'Quantity must be a positive integer'); const updated = await prisma.$transaction(async tx => { const request = await tx.assetRequest.findUnique({ where: { id: req.params.id } }); if (!request || request.status !== RequestStatus.PENDING) throw new HttpError(409, 'INVALID_STATUS', 'Only pending requests can be modified'); const item = await tx.requestItem.findFirst({ where: { id: req.params.itemId, requestId: request.id } }); if (!item) throw new HttpError(404, 'REQUEST_ITEM_NOT_FOUND', 'Request item not found'); const asset = await tx.asset.findUnique({ where: { id: item.assetId } }); if (!asset || quantity > asset.availableQty) throw new HttpError(409, 'INSUFFICIENT_INVENTORY', 'Requested quantity is unavailable'); const result = await tx.requestItem.update({ where: { id: item.id }, data: { quantity }, include: { asset: true } }); await audit(tx, req.auth!.userId, 'REQUEST_QUANTITY_MODIFIED', 'RequestItem', item.id, { quantity }); return result; }); res.json({ success: true, data: updated }); });


router.get('/innovation-hub/projects', requireAuth, async (req, res) => {
  const projects = req.auth!.role === Role.ADMIN
    ? await prisma.innovationProject.findMany({ orderBy: { createdAt: 'desc' }, include: { owner: { select: { id: true, fullName: true, email: true } } } })
    : await prisma.innovationProject.findMany({
        where: { OR: [{ ownerId: req.auth!.userId }, { members: { some: { userId: req.auth!.userId } } }] },
        orderBy: { createdAt: 'desc' },
        include: { owner: { select: { id: true, fullName: true, email: true } } }
      });
  res.json(projects);
});

router.get('/innovation-hub/requests', requireAuth, async (req, res) => {
  const query = innovationSupportQuery.parse(req.query);
  const dateFrom = query.dateFrom ? new Date(`${query.dateFrom}T00:00:00.000Z`) : undefined;
  const dateToExclusive = query.dateTo ? new Date(`${query.dateTo}T00:00:00.000Z`) : undefined;
  dateToExclusive?.setUTCDate(dateToExclusive.getUTCDate() + 1);
  const dateFilter = dateFrom || dateToExclusive ? {
    ...(dateFrom ? { gte: dateFrom } : {}),
    ...(dateToExclusive ? { lt: dateToExclusive } : {})
  } : undefined;

  const textConditions: Prisma.InnovationSupportRequestWhereInput = query.q ? {
    OR: [
      { referenceCode: { contains: query.q, mode: 'insensitive' } },
      { id: { contains: query.q, mode: 'insensitive' } },
      { title: { contains: query.q, mode: 'insensitive' } },
      { description: { contains: query.q, mode: 'insensitive' } },
      { country: { contains: query.q, mode: 'insensitive' } },
      { project: { name: { contains: query.q, mode: 'insensitive' } } },
      { createdBy: { OR: [{ fullName: { contains: query.q, mode: 'insensitive' } }, { email: { contains: query.q, mode: 'insensitive' } }] } }
    ]
  } : {};

  const requests = await prisma.innovationSupportRequest.findMany({
    where: {
      ...textConditions,
      ...(query.status ? { status: query.status } : {}),
      ...(query.category ? { category: query.category } : {}),
      ...(query.priority ? { priority: query.priority } : {}),
      ...(dateFilter ? { createdAt: dateFilter } : {}),
      ...(req.auth!.role === Role.ADMIN ? {} : { createdById: req.auth!.userId })
    },
    include: {
      project: { include: { owner: { select: { id: true, fullName: true, email: true } }, members: { include: { user: { select: { id: true, fullName: true, email: true } } } } } },
      createdBy: { select: { id: true, fullName: true, email: true } },
      assignedTo: { select: { id: true, fullName: true, email: true } },
      assignments: { include: { owner: { select: { id: true, fullName: true, email: true } } }, orderBy: { createdAt: 'desc' } },
      comments: { where: req.auth!.role === Role.ADMIN ? {} : { visibility: CommentVisibility.REQUESTER_VISIBLE }, include: { author: { select: { id: true, fullName: true, email: true } } }, orderBy: { createdAt: 'asc' } },
      delivery: true,
      feedback: true,
      history: { include: { changedBy: { select: { id: true, fullName: true } } }, orderBy: { createdAt: 'desc' } }
    },
    orderBy: { createdAt: 'desc' }
  });
  res.json(requests);
});


router.post('/innovation-hub/requests', requireAuth, async (req, res) => {
  const body = req.body ?? {};
  const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';
  const projectName = typeof body.projectName === 'string' ? body.projectName.trim() : '';
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  const description = typeof body.description === 'string' ? body.description.trim() : '';
  const country = typeof body.country === 'string' && body.country.trim() ? body.country.trim() : 'Not specified';
  if (!title || !description || (!projectId && !projectName)) throw new HttpError(422, 'INVALID_SUPPORT_REQUEST', 'Project, title, and description are required');

  const categoryValue = typeof body.category === 'string' ? body.category.toUpperCase() : '';
  const priorityValue = typeof body.priority === 'string' ? body.priority.toUpperCase() : 'MEDIUM';
  const category = Object.values(InnovationRequestCategory).includes(categoryValue as InnovationRequestCategory) ? categoryValue as InnovationRequestCategory : InnovationRequestCategory.OTHER;
  const priority = Object.values(InnovationRequestPriority).includes(priorityValue as InnovationRequestPriority) ? priorityValue as InnovationRequestPriority : InnovationRequestPriority.MEDIUM;
  if (priority === InnovationRequestPriority.URGENT && (!body.urgencyReason?.trim?.() || !body.urgencyJustification?.trim?.())) throw new HttpError(422, 'URGENT_DETAILS_REQUIRED', 'Urgent requests require a reason and justification');

  const created = await prisma.$transaction(async tx => {
    let project;
    if (projectId) {
      project = await tx.innovationProject.findFirst({ where: { id: projectId, OR: [{ ownerId: req.auth!.userId }, { members: { some: { userId: req.auth!.userId } } }] } });
      if (!project) throw new HttpError(403, 'PROJECT_ACCESS_DENIED', 'You do not own or belong to this project');
    } else {
      project = await tx.innovationProject.upsert({
        where: { name: projectName },
        update: {},
        create: { name: projectName, description: 'Created from the Support Hub.', ownerId: req.auth!.userId }
      });
      if (project.ownerId !== req.auth!.userId) throw new HttpError(403, 'PROJECT_ACCESS_DENIED', 'You do not own this project');
    }

    const referenceCode = await nextSupportReference(tx);
    return tx.innovationSupportRequest.create({
      data: {
        referenceCode,
        projectId: project.id,
        createdById: req.auth!.userId,
        title,
        description,
        category,
        categoryDetails: typeof body.categoryDetails === 'object' && body.categoryDetails !== null ? body.categoryDetails : {},
        priority,
        country,
        slaDeadline: body.slaDeadline ? new Date(body.slaDeadline) : null,
        targetDeliveryWindow: typeof body.targetDeliveryWindow === 'string' ? body.targetDeliveryWindow.trim() || null : null,
        urgencyReason: priority === InnovationRequestPriority.URGENT ? String(body.urgencyReason).trim() : null,
        urgencyJustification: priority === InnovationRequestPriority.URGENT ? String(body.urgencyJustification).trim() : null,
        status: InnovationRequestStatus.SUBMITTED
      },
      include: { project: true, createdBy: { select: { id: true, fullName: true, email: true } } }
    });
  });
  await audit(prisma, req.auth!.userId, 'INNOVATION_SUPPORT_REQUEST_CREATED', 'InnovationSupportRequest', created.id, { referenceCode: created.referenceCode, projectId: created.projectId, category: created.category, priority: created.priority });
  res.status(201).json({ success: true, id: created.id, data: created });
});

router.patch('/innovation-hub/requests/:id/status', ...admin, async (req, res) => {
  const id = routeId(req);
  const status = typeof req.body.status === 'string' ? req.body.status.toUpperCase() as InnovationRequestStatus : undefined;
  if (!status || !Object.values(InnovationRequestStatus).includes(status)) throw new HttpError(422, 'INVALID_STATUS', 'Invalid support request status');
  const note = typeof req.body.note === 'string' ? req.body.note.trim() : '';
  const declineReason = typeof req.body.declineReason === 'string' ? req.body.declineReason.trim() : '';
  const clarificationPrompt = typeof req.body.clarificationPrompt === 'string' ? req.body.clarificationPrompt.trim() : '';
  const current = await prisma.innovationSupportRequest.findUnique({ where: { id } });
  if (!current) throw new HttpError(404, 'SUPPORT_REQUEST_NOT_FOUND', 'Support request not found');
  if (!(supportTransitionAllowed[current.status] ?? []).includes(status)) throw new HttpError(409, 'INVALID_STATUS_TRANSITION', `Cannot move support request from ${current.status} to ${status}`);
  if (current.status === InnovationRequestStatus.COMPLETED && status === InnovationRequestStatus.CLOSED) {
    const delivery = await prisma.supportDelivery.findUnique({ where: { requestId: id } });
    if (!delivery) throw new HttpError(409, 'DELIVERY_REQUIRED', 'Capture delivery and outcome before closing the request');
  }
  if (status === InnovationRequestStatus.DECLINED && !declineReason) throw new HttpError(422, 'DECLINE_REASON_REQUIRED', 'A decline reason is required');
  if (status === InnovationRequestStatus.NEEDS_INFO && !clarificationPrompt) throw new HttpError(422, 'CLARIFICATION_PROMPT_REQUIRED', 'A clarification prompt is required');

  const updated = await prisma.$transaction(async tx => {
    const result = await tx.innovationSupportRequest.update({
      where: { id },
      data: {
        status,
        ...(status === InnovationRequestStatus.DECLINED ? { declineReason } : {}),
        ...(status === InnovationRequestStatus.NEEDS_INFO ? { clarificationPrompt } : {})
      }
    });
    await tx.innovationRequestHistory.create({ data: { requestId: id, previousStatus: current.status, newStatus: status, changedById: req.auth!.userId, note: note || null } });
    await audit(tx, req.auth!.userId, 'INNOVATION_SUPPORT_REQUEST_STATUS_CHANGED', 'InnovationSupportRequest', id, { previousStatus: current.status, newStatus: status, declineReason: status === InnovationRequestStatus.DECLINED ? declineReason : undefined, clarificationPrompt: status === InnovationRequestStatus.NEEDS_INFO ? clarificationPrompt : undefined });
    return result;
  });
  res.json({ success: true, data: updated });
});

router.get('/innovation-hub/requests/:id', requireAuth, async (req, res) => {
  const request = await prisma.innovationSupportRequest.findUnique({
    where: { id: routeId(req) },
    include: {
      project: true,
      createdBy: { select: { id: true, fullName: true, email: true } },
      assignedTo: { select: { id: true, fullName: true, email: true } },
      assignments: { include: { owner: { select: { id: true, fullName: true, email: true } } } },
      comments: { where: req.auth!.role === Role.ADMIN ? {} : { visibility: CommentVisibility.REQUESTER_VISIBLE }, include: { author: { select: { id: true, fullName: true, email: true } } }, orderBy: { createdAt: 'asc' } },
      delivery: true,
      feedback: true,
      history: { include: { changedBy: { select: { id: true, fullName: true } } }, orderBy: { createdAt: 'desc' } }
    }
  });
  if (!request) throw new HttpError(404, 'SUPPORT_REQUEST_NOT_FOUND', 'Support request not found');
  if (req.auth!.role !== Role.ADMIN && request.createdById !== req.auth!.userId) throw new HttpError(403, 'SUPPORT_REQUEST_ACCESS_DENIED', 'You cannot view this support request');
  res.json({ success: true, data: request });
});

router.patch('/innovation-hub/requests/:id/assign', ...admin, async (req, res) => {
  const ownerId = typeof req.body.ownerId === 'string' ? req.body.ownerId.trim() : '';
  if (!ownerId) throw new HttpError(422, 'OWNER_REQUIRED', 'A support owner is required');
  const owner = await prisma.user.findUnique({ where: { id: ownerId }, select: { id: true, role: true } });
  if (!owner || owner.role !== Role.ADMIN) throw new HttpError(422, 'INVALID_SUPPORT_OWNER', 'Assignment owner must be an administrator/support user');
  const id = routeId(req);
  const current = await prisma.innovationSupportRequest.findUnique({ where: { id } });
  if (!current) throw new HttpError(404, 'SUPPORT_REQUEST_NOT_FOUND', 'Support request not found');
  if (current.status !== InnovationRequestStatus.APPROVED) throw new HttpError(409, 'INVALID_STATUS_TRANSITION', 'Only approved requests can be assigned');
  const updated = await prisma.$transaction(async tx => {
    await tx.supportAssignment.create({ data: { requestId: id, ownerId, status: 'ASSIGNED' } });
    const result = await tx.innovationSupportRequest.update({ where: { id }, data: { assignedToId: ownerId, status: InnovationRequestStatus.ASSIGNED } });
    await tx.innovationRequestHistory.create({ data: { requestId: id, previousStatus: current.status, newStatus: InnovationRequestStatus.ASSIGNED, changedById: req.auth!.userId, note: 'Support owner assigned' } });
    await audit(tx, req.auth!.userId, 'INNOVATION_SUPPORT_REQUEST_ASSIGNED', 'InnovationSupportRequest', id, { ownerId });
    return result;
  });
  res.json({ success: true, data: updated });
});

router.post('/innovation-hub/requests/:id/comments', requireAuth, async (req, res) => {
  const id = routeId(req);
  const content = typeof req.body.content === 'string' ? req.body.content.trim() : '';
  if (!content) throw new HttpError(422, 'COMMENT_REQUIRED', 'Comment content is required');
  const request = await prisma.innovationSupportRequest.findUnique({ where: { id } });
  if (!request) throw new HttpError(404, 'SUPPORT_REQUEST_NOT_FOUND', 'Support request not found');
  if (req.auth!.role !== Role.ADMIN && request.createdById !== req.auth!.userId) throw new HttpError(403, 'SUPPORT_REQUEST_ACCESS_DENIED', 'You cannot comment on this request');
  const visibility = req.auth!.role === Role.ADMIN && req.body.visibility === 'INTERNAL_ONLY' ? CommentVisibility.INTERNAL_ONLY : CommentVisibility.REQUESTER_VISIBLE;
  const comment = await prisma.requestComment.create({ data: { requestId: id, authorId: req.auth!.userId, content, visibility } });
  await audit(prisma, req.auth!.userId, 'INNOVATION_SUPPORT_REQUEST_COMMENTED', 'InnovationSupportRequest', id, { commentId: comment.id, visibility });
  res.status(201).json({ success: true, data: req.auth!.role === Role.ADMIN ? comment : visibility === CommentVisibility.REQUESTER_VISIBLE ? comment : null });
});
router.post('/innovation-hub/requests/:id/respond', ...innovator, async (req, res) => {
  const id = routeId(req);
  const response = typeof req.body.response === 'string' ? req.body.response.trim() : '';
  if (!response) throw new HttpError(422, 'RESPONSE_REQUIRED', 'A clarification response is required');
  const current = await prisma.innovationSupportRequest.findUnique({ where: { id } });
  if (!current) throw new HttpError(404, 'SUPPORT_REQUEST_NOT_FOUND', 'Support request not found');
  if (current.createdById !== req.auth!.userId) throw new HttpError(403, 'SUPPORT_REQUEST_ACCESS_DENIED', 'You cannot respond to this request');
  if (current.status !== InnovationRequestStatus.NEEDS_INFO) throw new HttpError(409, 'INVALID_STATUS_TRANSITION', 'Clarification response is only valid while information is requested');
  const updated = await prisma.$transaction(async tx => {
    const result = await tx.innovationSupportRequest.update({ where: { id }, data: { status: InnovationRequestStatus.UNDER_REVIEW } });
    await tx.requestComment.create({ data: { requestId: id, authorId: req.auth!.userId, content: response, visibility: CommentVisibility.REQUESTER_VISIBLE } });
    await tx.innovationRequestHistory.create({ data: { requestId: id, previousStatus: InnovationRequestStatus.NEEDS_INFO, newStatus: InnovationRequestStatus.UNDER_REVIEW, changedById: req.auth!.userId, note: 'Innovator provided requested information' } });
    await audit(tx, req.auth!.userId, 'INNOVATION_SUPPORT_REQUEST_INFORMATION_RESPONDED', 'InnovationSupportRequest', id, { response });
    return result;
  });
  res.json({ success: true, data: updated });
});
router.post('/innovation-hub/requests/:id/delivery', ...admin, async (req, res) => {
  const id = routeId(req);
  const summary = typeof req.body.summary === 'string' ? req.body.summary.trim() : '';
  const actualOutcome = typeof req.body.actualOutcome === 'string' ? req.body.actualOutcome.trim() : '';
  const deliveryDate = req.body.deliveryDate ? new Date(req.body.deliveryDate) : new Date();
  if (!summary || !actualOutcome || Number.isNaN(deliveryDate.getTime())) throw new HttpError(422, 'INVALID_DELIVERY', 'Delivery summary, actual outcome, and a valid delivery date are required');
  const evidenceLinks = safeEvidenceLinks(req.body.evidenceLinks);
  const current = await prisma.innovationSupportRequest.findUnique({ where: { id } });
  if (!current) throw new HttpError(404, 'SUPPORT_REQUEST_NOT_FOUND', 'Support request not found');
  if (current.status !== InnovationRequestStatus.IN_PROGRESS) throw new HttpError(409, 'INVALID_STATUS_TRANSITION', 'Delivery can only be captured while in progress');
  const updated = await prisma.$transaction(async tx => {
    await tx.supportDelivery.create({ data: { requestId: id, recorderId: req.auth!.userId, summary, actualOutcome, evidenceLinks, deliveryDate } });
    const result = await tx.innovationSupportRequest.update({ where: { id }, data: { status: InnovationRequestStatus.COMPLETED } });
    await tx.innovationRequestHistory.create({ data: { requestId: id, previousStatus: current.status, newStatus: InnovationRequestStatus.COMPLETED, changedById: req.auth!.userId, note: 'Delivery completed and outcome captured' } });
    await audit(tx, req.auth!.userId, 'INNOVATION_SUPPORT_REQUEST_COMPLETED', 'InnovationSupportRequest', id, { deliveryDate, evidenceLinkCount: evidenceLinks.length });
    return result;
  });
  res.json({ success: true, data: updated });
});
router.post('/innovation-hub/requests/:id/feedback', ...innovator, async (req, res) => {
  const id = routeId(req);
  const rating = Number(req.body.rating);
  const comment = typeof req.body.comment === 'string' ? req.body.comment.trim() : null;
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new HttpError(422, 'INVALID_RATING', 'Rating must be an integer from 1 to 5');
  const current = await prisma.innovationSupportRequest.findUnique({ where: { id }, include: { feedback: true } });
  if (!current) throw new HttpError(404, 'SUPPORT_REQUEST_NOT_FOUND', 'Support request not found');
  if (current.createdById !== req.auth!.userId) throw new HttpError(403, 'SUPPORT_REQUEST_ACCESS_DENIED', 'You cannot submit feedback for this request');
  if (!['COMPLETED', 'CLOSED'].includes(current.status)) throw new HttpError(409, 'FEEDBACK_NOT_AVAILABLE', 'Feedback is available after completion');
  if (current.feedback) throw new HttpError(409, 'FEEDBACK_ALREADY_SUBMITTED', 'Feedback has already been submitted');
  const feedback = await prisma.innovationSupportFeedback.create({ data: { requestId: id, authorId: req.auth!.userId, rating, comment } });
  await audit(prisma, req.auth!.userId, 'INNOVATION_SUPPORT_REQUEST_FEEDBACK_SUBMITTED', 'InnovationSupportRequest', id, { rating });
  res.status(201).json({ success: true, data: feedback });
});

router.get('/support/projects', ...innovator, async (req, res) => {
  const projects = await prisma.supportProject.findMany({
    where: { innovatorId: req.auth!.userId, status: SupportProjectStatus.ACTIVE },
    select: { id: true, name: true, status: true, innovatorId: true, createdAt: true, updatedAt: true },
    orderBy: { name: 'asc' }
  });
  res.json({ success: true, data: projects });
});

router.post('/support/projects', ...innovator, async (req, res) => {
  const input = supportProjectSchema.parse(req.body);
  const project = await prisma.supportProject.create({
    data: {
      name: input.name,
      status: SupportProjectStatus.ACTIVE,
      innovatorId: req.auth!.userId
    },
    select: { id: true, name: true, status: true, innovatorId: true, createdAt: true, updatedAt: true }
  });
  await audit(prisma, req.auth!.userId, 'SUPPORT_PROJECT_CREATED', 'SupportProject', project.id, { name: project.name });
  res.status(201).json({ success: true, data: project });
});

router.post('/support/requests', ...innovator, async (req, res) => {
  const input = supportRequestSchema.parse(req.body);
  const project = await prisma.supportProject.findFirst({ where: { id: input.projectId, innovatorId: req.auth!.userId, status: SupportProjectStatus.ACTIVE } });
  if (!project) throw new HttpError(404, 'SUPPORT_PROJECT_NOT_FOUND', 'Choose an active project that belongs to your account');
  const request = await prisma.supportRequest.create({
    data: {
      reference: `ISH-${new Date().getFullYear()}-${randomUUID().slice(0, 8).toUpperCase()}`,
      category: input.category,
      priority: input.priority,
      status: SupportStatus.SUBMITTED,
      title: input.title,
      description: input.description,
      projectId: project.id,
      details: input.details as Prisma.InputJsonValue,
      requesterId: req.auth!.userId
    },
    include: includeSupportRequest
  });
  await audit(prisma, req.auth!.userId, 'SUPPORT_REQUEST_CREATED', 'SupportRequest', request.id, { reference: request.reference, category: request.category, projectId: project.id });
  res.status(201).json({ success: true, data: visibleSupportRequest(request, false) });
});

router.get('/support/requests', ...innovator, async (req, res) => {
  const requests = await prisma.supportRequest.findMany({
    where: { requesterId: req.auth!.userId },
    include: includeSupportRequest,
    orderBy: { updatedAt: 'desc' }
  });
  res.json({ success: true, data: requests.map(request => visibleSupportRequest(request, false)) });
});

router.get('/support/requests/:id', requireAuth, async (req, res) => {
  const request = await prisma.supportRequest.findUnique({ where: { id: routeId(req) }, include: includeSupportRequest });
  if (!request || (req.auth!.role !== Role.ADMIN && request.requesterId !== req.auth!.userId)) throw new HttpError(404, 'SUPPORT_REQUEST_NOT_FOUND', 'Support request not found');
  res.json({ success: true, data: visibleSupportRequest(request, req.auth!.role === Role.ADMIN) });
});

router.post('/support/requests/:id/replies', requireAuth, async (req, res) => {
  const id = routeId(req);
  const input = supportReplySchema.parse(req.body);
  const isAdmin = req.auth!.role === Role.ADMIN;
  const current = await prisma.supportRequest.findUnique({ where: { id } });
  if (!current || (!isAdmin && current.requesterId !== req.auth!.userId)) throw new HttpError(404, 'SUPPORT_REQUEST_NOT_FOUND', 'Support request not found');
  if (current.status === SupportStatus.CLOSED || current.status === SupportStatus.DECLINED) throw new HttpError(409, 'SUPPORT_REQUEST_CLOSED', 'This support request is closed to replies');
  if (input.internalOnly && !isAdmin) throw new HttpError(403, 'FORBIDDEN', 'Only administrators can add internal notes');

  const isClarification = !isAdmin && current.status === SupportStatus.NEEDS_INFORMATION;
  const updateKind = isClarification ? SupportUpdateKind.CLARIFICATION_RESPONSE :
    isAdmin && current.status === SupportStatus.NEEDS_INFORMATION ? SupportUpdateKind.CLARIFICATION_REQUEST : SupportUpdateKind.COMMENT;
  const result = await prisma.$transaction(async tx => {
    await tx.supportUpdate.create({
      data: {
        requestId: id,
        authorId: req.auth!.userId,
        body: input.message,
        visibility: isAdmin && input.internalOnly ? SupportUpdateVisibility.INTERNAL : SupportUpdateVisibility.REQUESTER,
        kind: updateKind
      }
    });
    const shouldResumeReview = isClarification;
    const updated = await tx.supportRequest.update({
      where: { id },
      data: shouldResumeReview ? { status: SupportStatus.UNDER_REVIEW } : {},
      include: includeSupportRequest
    });
    await audit(tx, req.auth!.userId, input.internalOnly ? 'SUPPORT_INTERNAL_NOTE_ADDED' : 'SUPPORT_REPLY_ADDED', 'SupportRequest', id, { kind: updateKind, ...(shouldResumeReview ? { status: SupportStatus.UNDER_REVIEW } : {}) });
    return updated;
  });
  res.status(201).json({ success: true, data: visibleSupportRequest(result, isAdmin) });
});

router.get('/admin/support/requests', ...admin, async (req, res) => {
  const query = supportAdminQuery.parse(req.query);
  const search = query.search;
  const requests = await prisma.supportRequest.findMany({
    where: {
      ...(query.status ? { status: query.status } : {}),
      ...(query.category ? { category: query.category } : {}),
      ...(search ? { OR: [
        { reference: { contains: search, mode: 'insensitive' } },
        { title: { contains: search, mode: 'insensitive' } },
        { description: { contains: search, mode: 'insensitive' } },
        { requester: { fullName: { contains: search, mode: 'insensitive' } } },
        { requester: { email: { contains: search, mode: 'insensitive' } } },
        { project: { name: { contains: search, mode: 'insensitive' } } }
      ] } : {})
    },
    include: includeSupportRequest,
    orderBy: [{ status: 'asc' }, { updatedAt: 'desc' }],
    take: 200
  });
  res.json({ success: true, data: requests });
});

router.patch('/admin/support/requests/:id/status', ...admin, async (req, res) => {
  const id = routeId(req);
  const input = supportStatusSchema.parse(req.body);
  const current = await prisma.supportRequest.findUnique({ where: { id } });
  if (!current) throw new HttpError(404, 'SUPPORT_REQUEST_NOT_FOUND', 'Support request not found');
  if (current.status !== input.status && !supportTransitions[current.status].includes(input.status)) {
    throw new HttpError(409, 'INVALID_SUPPORT_TRANSITION', `Cannot move a support request from ${current.status} to ${input.status}`);
  }
  const updated = await prisma.$transaction(async tx => {
    const request = await tx.supportRequest.update({
      where: { id },
      data: {
        status: input.status,
        ...(input.status === SupportStatus.DECLINED ? { declineReason: input.declineReason } : {}),
        ...(input.status === SupportStatus.DEFERRED ? { deferReason: input.deferReason } : {}),
        ...(input.status === SupportStatus.ASSIGNED ? { assignedToId: req.auth!.userId } : {}),
        ...(input.status === SupportStatus.COMPLETED ? { deliverySummary: input.deliverySummary, actualOutcome: input.actualOutcome, completedAt: new Date() } : {}),
        ...(input.status === SupportStatus.CLOSED ? { closedAt: new Date() } : {})
      },
      include: includeSupportRequest
    });
    await tx.supportUpdate.create({
      data: {
        requestId: id,
        authorId: req.auth!.userId,
        body: `Status changed from ${current.status.replace(/_/g, ' ')} to ${input.status.replace(/_/g, ' ')}.${input.declineReason ? ` ${input.declineReason}` : ''}${input.deferReason ? ` ${input.deferReason}` : ''}`,
        visibility: SupportUpdateVisibility.REQUESTER,
        kind: SupportUpdateKind.STATUS_CHANGE
      }
    });
    await audit(tx, req.auth!.userId, 'SUPPORT_STATUS_CHANGED', 'SupportRequest', id, { from: current.status, to: input.status });
    return tx.supportRequest.findUniqueOrThrow({ where: { id }, include: includeSupportRequest });
  });
  res.json({ success: true, data: updated });
});

export default router;
