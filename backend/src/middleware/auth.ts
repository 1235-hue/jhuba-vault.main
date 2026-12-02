import { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { Role } from '@prisma/client';
import { env } from '../config/env';
import { prisma } from '../config/prisma';
import { HttpError } from './errors';
export async function requireAuth(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const header = req.header('authorization');
  if (!header?.startsWith('Bearer ')) {
    next(new HttpError(401, 'UNAUTHENTICATED', 'Authentication is required'));
    return;
  }

  let claims: string | jwt.JwtPayload;
  try {
    claims = jwt.verify(header.slice(7), env.JWT_SECRET);
  } catch {
    next(new HttpError(401, 'INVALID_TOKEN', 'Invalid or expired token'));
    return;
  }

  if (typeof claims === 'string' || typeof claims.userId !== 'string' || !claims.userId) {
    next(new HttpError(401, 'INVALID_TOKEN', 'Invalid or expired token'));
    return;
  }

  const user = await prisma.user.findUnique({
    where: { id: claims.userId },
    select: { id: true, role: true }
  });
  if (!user) {
    next(new HttpError(401, 'INVALID_TOKEN', 'Invalid or expired token'));
    return;
  }

  req.auth = { userId: user.id, role: user.role };
  next();
}

export function requireRole(role: Role) { return (req: Request, _res: Response, next: NextFunction): void => { if (req.auth?.role !== role) return next(new HttpError(403, 'FORBIDDEN', 'You do not have permission for this resource')); next(); }; }
