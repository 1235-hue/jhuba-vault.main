import { Role } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../config/prisma';
import { signToken } from '../utils/jwt';
import { requireAuth, requireRole } from './auth';
import type { NextFunction, Request, Response } from 'express';

vi.mock('../config/prisma', () => ({
  prisma: {
    user: {
      findUnique: vi.fn()
    }
  }
}));

const findUnique = vi.mocked(prisma.user.findUnique);
const response = {} as Response;

function makeRequest(token?: string): Request {
  return {
    header: vi.fn().mockReturnValue(token ? `Bearer ${token}` : undefined)
  } as unknown as Request;
}

describe('authentication middleware', () => {
  beforeEach(() => {
    findUnique.mockReset();
  });

  it('uses the current database role instead of the role in a JWT', async () => {
    findUnique.mockResolvedValue({ id: 'user-1', role: Role.INNOVATOR } as never);
    const request = makeRequest(signToken('user-1', Role.ADMIN));
    const next = vi.fn();

    await requireAuth(request, response, next as unknown as NextFunction);

    expect(findUnique).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      select: { id: true, role: true }
    });
    expect(request.auth).toEqual({ userId: 'user-1', role: Role.INNOVATOR });

    next.mockClear();
    requireRole(Role.ADMIN)(request, response, next as unknown as NextFunction);
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 403 }));
  });

  it('rejects tokens for users that no longer exist', async () => {
    findUnique.mockResolvedValue(null);
    const next = vi.fn();

    await requireAuth(makeRequest(signToken('deleted-user', Role.ADMIN)), response, next as unknown as NextFunction);

    expect(next.mock.calls[0][0]).toMatchObject({ status: 401, code: 'INVALID_TOKEN' });
  });

  it('rejects invalid tokens without querying the database', async () => {
    const next = vi.fn();

    await requireAuth(makeRequest('invalid-token'), response, next as unknown as NextFunction);

    expect(findUnique).not.toHaveBeenCalled();
    expect(next.mock.calls[0][0]).toMatchObject({ status: 401, code: 'INVALID_TOKEN' });
  });
});
