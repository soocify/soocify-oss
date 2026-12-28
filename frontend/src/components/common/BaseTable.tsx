'use client';

import { useState } from 'react';
import { ArrowUpward as SortIcon } from '@/components/icons';
import { TableSkeleton } from '@/components/LoadingStates';
import {
  Card,
  CardBody,
  EmptyState,
  Pagination,
  TBody,
  TD,
  TH,
  THead,
  TR,
  Table,
  cn,
} from '@/components/ui';

export interface Column {
  id: string;
  label: string;
  minWidth?: number;
  align?: 'left' | 'right' | 'center';
  format?: (value: any, row?: any) => any;
  sortable?: boolean;
}

interface BaseTableProps {
  columns: Column[];
  rows: any[];
  loading?: boolean;
  page: number;
  rowsPerPage: number;
  total: number;
  onPageChange: (page: number) => void;
  /** Kept so callers need no change; the rows-per-page selector went with MUI's TablePagination. */
  onRowsPerPageChange?: (rowsPerPage: number) => void;
  renderActions?: (row: any) => React.ReactNode;
  emptyMessage?: string;
  /** No longer rendered — see onRowsPerPageChange. */
  rowsPerPageOptions?: number[];
  onSort?: (columnId: string, direction: 'asc' | 'desc') => void;
  sortBy?: string;
  sortDirection?: 'asc' | 'desc';
}

export function BaseTable({
  columns,
  rows,
  loading = false,
  page,
  rowsPerPage,
  total,
  onPageChange,
  renderActions,
  emptyMessage = 'No data available',
  onSort,
  sortBy,
  sortDirection = 'asc',
}: BaseTableProps) {
  const [localSortBy, setLocalSortBy] = useState<string | undefined>(sortBy);
  const [localSortDirection, setLocalSortDirection] = useState<'asc' | 'desc'>(sortDirection);

  const handleSort = (columnId: string) => {
    const isAsc = localSortBy === columnId && localSortDirection === 'asc';
    const newDirection = isAsc ? 'desc' : 'asc';

    setLocalSortBy(columnId);
    setLocalSortDirection(newDirection);

    if (onSort) {
      onSort(columnId, newDirection);
    }
  };

  if (loading) {
    return (
      <Card>
        <CardBody>
          <TableSkeleton rows={6} columns={Math.min(Math.max(columns.length, 3), 6)} />
        </CardBody>
      </Card>
    );
  }

  if (!rows || rows.length === 0) {
    return (
      <Card>
        <CardBody>
          <EmptyState title={emptyMessage} />
        </CardBody>
      </Card>
    );
  }

  const pageCount = Math.max(1, Math.ceil(total / rowsPerPage));

  return (
    <Card>
      <CardBody>
        <div className="overflow-x-auto">
          <Table>
            <THead>
              <TR>
                {columns.map((column) => (
                  <TH
                    key={column.id}
                    align={column.align === 'center' ? undefined : column.align}
                    style={{ minWidth: column.minWidth }}
                  >
                    {column.sortable && onSort ? (
                      // A sortable header is a button, not a label with a click
                      // handler — MUI's TableSortLabel rendered a span, so the
                      // sort could not be reached by keyboard.
                      <button
                        type="button"
                        onClick={() => handleSort(column.id)}
                        className="inline-flex items-center gap-1 font-inherit uppercase tracking-wide hover:text-text"
                        aria-label={`Sort by ${column.label}`}
                      >
                        {column.label}
                        <SortIcon
                          style={{ fontSize: 14 }}
                          className={cn(
                            'transition-opacity',
                            localSortBy === column.id ? 'opacity-100' : 'opacity-0',
                            localSortBy === column.id && localSortDirection === 'desc'
                              ? 'rotate-180'
                              : '',
                          )}
                        />
                      </button>
                    ) : (
                      column.label
                    )}
                  </TH>
                ))}
                {renderActions && <TH align="right">Actions</TH>}
              </TR>
            </THead>
            <TBody>
              {rows.map((row, index) => (
                <TR key={row.id || index}>
                  {columns.map((column) => {
                    const value = row[column.id];

                    return (
                      <TD
                        key={column.id}
                        align={column.align === 'center' ? undefined : column.align}
                      >
                        {column.format ? column.format(value, row) : value}
                      </TD>
                    );
                  })}
                  {renderActions && <TD align="right">{renderActions(row)}</TD>}
                </TR>
              ))}
            </TBody>
          </Table>
        </div>

        <Pagination page={page} pageCount={pageCount} onChange={onPageChange} className="mt-4" />
      </CardBody>
    </Card>
  );
}
