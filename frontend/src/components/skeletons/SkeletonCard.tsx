'use client';

import { Card, CardBody } from '@/components/ui';

/**
 * A placeholder block. One class rather than MUI's Skeleton: a pulsing surface
 * is all a skeleton is, and keeping it here means every skeleton in the app
 * animates in step.
 */
function Bar({ className = '' }: { className?: string }) {
  return <span aria-hidden className={`skeleton block ${className}`} />;
}

export function SkeletonCard() {
  return (
    <Card>
      <CardBody>
        <Bar className="h-[200px] w-full" />
        <div className="space-y-2 pt-4">
          <Bar className="h-[32px] w-[60%]" />
          <Bar className="h-4 w-[100%]" />
          <Bar className="h-4 w-[100%]" />
          <Bar className="h-4 w-[40%]" />
        </div>
      </CardBody>
    </Card>
  );
}

export function SkeletonPost() {
  return (
    <Card className="mb-4">
      <CardBody>
        {/* Header with avatar */}
        <div className="mb-4 flex items-center gap-3">
          <Bar className="size-[40px] shrink-0 rounded-full" />
          <div className="flex-1 space-y-2">
            <Bar className="h-4 w-[30%]" />
            <Bar className="h-4 w-[20%]" />
          </div>
        </div>

        {/* Content */}
        <Bar className="h-[300px] w-full" />
        <Bar className="h-4 w-[100%]" />
        <Bar className="h-4 w-[90%]" />
        <Bar className="h-4 w-[60%]" />

        {/* Actions */}
        <div className="mt-4 flex gap-3">
          <Bar className="h-[36px] w-[80px]" />
          <Bar className="h-[36px] w-[80px]" />
          <Bar className="h-[36px] w-[80px]" />
        </div>
      </CardBody>
    </Card>
  );
}

export function SkeletonClient() {
  return (
    <Card>
      <CardBody>
        <div className="mb-4 flex items-center gap-3">
          <Bar className="size-[56px] shrink-0 rounded-full" />
          <div className="flex-1 space-y-2">
            <Bar className="h-[28px] w-[40%]" />
            <Bar className="h-4 w-[30%]" />
          </div>
        </div>
        <Bar className="h-4 w-[100%]" />
        <Bar className="h-4 w-[80%]" />
        <div>
          <Bar className="h-[32px] w-[100px]" />
          <Bar className="h-[32px] w-[100px]" />
        </div>
      </CardBody>
    </Card>
  );
}

export function SkeletonTable({ rows = 5 }: { rows?: number }) {
  // Column widths mirror a typical admin table, so the placeholder has the
  // shape of what replaces it rather than a row of equal blocks.
  const columns = ['w-[5%]', 'w-[25%]', 'w-[20%]', 'w-[20%]', 'w-[15%]', 'w-[15%]'];

  return (
    <div className="space-y-3">
      {Array.from({ length: rows }).map((_, index) => (
        <div key={index} className="flex items-center gap-3">
          {columns.map((width) => (
            <Bar key={width} className={`h-10 ${width}`} />
          ))}
        </div>
      ))}
    </div>
  );
}

export function SkeletonGrid({ items = 6 }: { items?: number }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {Array.from({ length: items }).map((_, index) => (
        <SkeletonCard key={index} />
      ))}
    </div>
  );
}
