import { z } from 'zod';
import type { PaginationMeta } from './response';

export const MAX_PAGE_SIZE = 100;

export const paginationQuery = {
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(20),
  sortOrder: z.enum(['asc', 'desc']).default('desc'),
};

export interface PageRequest {
  page: number;
  limit: number;
}

export const toSkip = ({ page, limit }: PageRequest) => (page - 1) * limit;

export const buildPagination = ({ page, limit }: PageRequest, total: number): PaginationMeta => ({
  page,
  limit,
  total,
  totalPages: Math.max(1, Math.ceil(total / limit)),
});

export interface Paginated<T> {
  items: T[];
  pagination: PaginationMeta;
}

/** Escapes user input before using it inside a RegExp (prevents ReDoS / regex injection). */
export const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
