/**
 * Pagination parameters interface
 */
export interface PaginationParams {
  page?: number;
  limit?: number;
}

/**
 * Paginated result interface
 */
export interface PaginatedResult<T> {
  data: T[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

/**
 * Create paginated result object
 * @param data - Array of data items
 * @param total - Total number of items
 * @param page - Current page number (1-indexed)
 * @param limit - Items per page
 * @returns Paginated result object
 */
export function createPaginatedResult<T>(
  data: T[],
  total: number,
  page: number,
  limit: number,
): PaginatedResult<T> {
  return {
    data,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  };
}

/**
 * Calculate skip value for database query
 * @param page - Current page number (1-indexed)
 * @param limit - Items per page
 * @returns Number of items to skip
 */
export function calculateSkip(page: number, limit: number): number {
  return (page - 1) * limit;
}

/**
 * Normalize pagination parameters
 * @param params - Pagination parameters
 * @returns Normalized pagination parameters with defaults
 */
export function normalizePaginationParams(params?: PaginationParams): {
  page: number;
  limit: number;
  skip: number;
} {
  const page = Math.max(1, params?.page || 1);
  const limit = Math.min(100, Math.max(1, params?.limit || 10));
  const skip = calculateSkip(page, limit);

  return { page, limit, skip };
}

/**
 * Check if pagination is requested
 * @param params - Pagination parameters
 * @returns True if pagination is requested
 */
export function isPaginationRequested(params?: PaginationParams): boolean {
  return params !== undefined && (params.page !== undefined || params.limit !== undefined);
}

/**
 * Read `page`/`limit` query strings into safe numbers: garbage or out-of-range values
 * fall back to the defaults instead of reaching the database as NaN or a negative
 * offset.
 */
export function parsePaging(
  page: string | number | undefined,
  limit: string | number | undefined,
  defaults: { limit: number; maxLimit?: number } = { limit: 10 },
): { page: number; limit: number } {
  const maxLimit = defaults.maxLimit ?? 100;
  const p = Math.floor(Number(page));
  const l = Math.floor(Number(limit));
  return {
    page: Number.isFinite(p) && p >= 1 ? p : 1,
    limit: Number.isFinite(l) && l >= 1 ? Math.min(l, maxLimit) : defaults.limit,
  };
}
