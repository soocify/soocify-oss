'use client';

import Image from 'next/image';
import { useState, useEffect, useRef } from 'react';

interface OptimizedImageProps {
  src: string;
  alt: string;
  width?: number;
  height?: number;
  aspectRatio?: string;
  priority?: boolean;
  className?: string;
}

/**
 * Optimized image component with loading states and error handling
 */
export function OptimizedImage({
  src,
  alt,
  width,
  height,
  aspectRatio = '16/9',
  priority = false,
  className,
}: OptimizedImageProps) {
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(false);

  if (error) {
    return (
      <div
        className="flex items-center justify-center rounded-lg bg-surface-sunken text-sm text-text-muted"
        style={{ aspectRatio }}
      >
        Failed to load image
      </div>
    );
  }

  return (
    <div className="relative overflow-hidden" style={{ aspectRatio }}>
      {isLoading && (
        <div className="absolute inset-0 animate-pulse bg-surface-sunken" />
      )}
      <Image
        src={src}
        alt={alt}
        fill
        sizes="(max-width: 768px) 100vw, (max-width: 1200px) 50vw, 33vw"
        style={{ objectFit: 'cover' }}
        quality={85}
        priority={priority}
        placeholder="blur"
        blurDataURL="data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMTAwJSIgaGVpZ2h0PSIxMDAlIiB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciPjxyZWN0IHdpZHRoPSIxMDAlIiBoZWlnaHQ9IjEwMCUiIGZpbGw9IiNlZWUiLz48L3N2Zz4="
        onLoad={() => setIsLoading(false)}
        onError={() => {
          setIsLoading(false);
          setError(true);
        }}
        className={className}
      />
    </div>
  );
}

/**
 * Lazy load images when they enter viewport using IntersectionObserver
 */
export function LazyImage(props: OptimizedImageProps) {
  const [shouldLoad, setShouldLoad] = useState(false);
  const imgRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!imgRef.current) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setShouldLoad(true);
          observer.disconnect();
        }
      },
      { rootMargin: '50px' } // Start loading 50px before image enters viewport
    );

    observer.observe(imgRef.current);

    return () => observer.disconnect();
  }, []);

  return (
    <div ref={imgRef}>
      {shouldLoad ? (
        <OptimizedImage {...props} />
      ) : (
        <div
          className="animate-pulse rounded-lg bg-surface-sunken"
          style={{ aspectRatio: props.aspectRatio || '16/9' }}
        />
      )}
    </div>
  );
}
