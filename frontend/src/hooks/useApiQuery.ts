import { useState, useEffect, useCallback, useRef } from 'react';
import { ApiError, handleApiError, getErrorMessage } from '@/utils/errorHandler';

export interface UseApiQueryOptions<T> {
  // Enable/disable the query
  enabled?: boolean;
  // Refetch on mount
  refetchOnMount?: boolean;
  // Refetch on window focus
  refetchOnFocus?: boolean;
  // Stale time in milliseconds (data considered fresh during this period)
  staleTime?: number;
  // Retry on error
  retry?: boolean | number;
  // Retry delay in milliseconds
  retryDelay?: number;
  // Callback on success
  onSuccess?: (data: T) => void;
  // Callback on error
  onError?: (error: ApiError) => void;
}

export interface UseApiQueryResult<T> {
  data: T | null;
  error: ApiError | null;
  isLoading: boolean;
  isError: boolean;
  isSuccess: boolean;
  isFetching: boolean;
  refetch: () => Promise<void>;
}

/**
 * Custom hook for data fetching with loading, error, and data states
 * Includes cleanup to prevent memory leaks and proper TypeScript generics
 *
 * @param queryFn - Async function that returns the data
 * @param deps - Dependencies array (similar to useEffect)
 * @param options - Configuration options
 * @returns Query state and refetch function
 *
 * @example
 * const { data, error, isLoading, refetch } = useApiQuery(
 *   () => api.getUsers(),
 *   [],
 *   { enabled: true, retry: 3 }
 * );
 */
export function useApiQuery<T>(
  queryFn: () => Promise<T>,
  deps: React.DependencyList = [],
  options: UseApiQueryOptions<T> = {}
): UseApiQueryResult<T> {
  const {
    enabled = true,
    refetchOnMount = true,
    refetchOnFocus = false,
    staleTime = 0,
    retry = false,
    retryDelay = 1000,
    onSuccess,
    onError,
  } = options;

  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [isFetching, setIsFetching] = useState<boolean>(false);

  // Track if component is mounted to prevent state updates after unmount
  const isMountedRef = useRef<boolean>(true);
  const lastFetchTimeRef = useRef<number>(0);
  const retryCountRef = useRef<number>(0);

  // Cleanup on unmount
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  /**
   * Execute the query function
   */
  const executeQuery = useCallback(
    async (isRefetch: boolean = false): Promise<void> => {
      if (!enabled) return;

      // Check if data is still fresh
      const now = Date.now();
      const timeSinceLastFetch = now - lastFetchTimeRef.current;
      if (!isRefetch && timeSinceLastFetch < staleTime && data !== null) {
        return;
      }

      // Set loading states
      if (!isMountedRef.current) return;

      if (data === null && !isRefetch) {
        setIsLoading(true);
      }
      setIsFetching(true);
      setError(null);

      try {
        const result = await queryFn();

        // Only update state if component is still mounted
        if (isMountedRef.current) {
          setData(result);
          setError(null);
          lastFetchTimeRef.current = Date.now();
          retryCountRef.current = 0;

          // Call success callback
          if (onSuccess) {
            onSuccess(result);
          }
        }
      } catch (err) {
        const apiError = handleApiError(err);

        // Only update state if component is still mounted
        if (isMountedRef.current) {
          setError(apiError);

          // Call error callback
          if (onError) {
            onError(apiError);
          }

          // Handle retry logic
          if (retry) {
            const maxRetries = typeof retry === 'number' ? retry : 3;
            if (retryCountRef.current < maxRetries) {
              retryCountRef.current++;

              // Wait before retrying
              setTimeout(() => {
                if (isMountedRef.current) {
                  executeQuery(isRefetch);
                }
              }, retryDelay * retryCountRef.current);
            }
          }
        }
      } finally {
        // Only update state if component is still mounted
        if (isMountedRef.current) {
          setIsLoading(false);
          setIsFetching(false);
        }
      }
    },
    [enabled, queryFn, staleTime, data, retry, retryDelay, onSuccess, onError]
  );

  /**
   * Refetch function to manually trigger query
   */
  const refetch = useCallback(async (): Promise<void> => {
    await executeQuery(true);
  }, [executeQuery]);

  // Execute query on mount or when dependencies change
  useEffect(() => {
    if (refetchOnMount) {
      executeQuery(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  // Refetch on window focus
  useEffect(() => {
    if (!refetchOnFocus) return;

    const handleFocus = () => {
      if (isMountedRef.current && enabled) {
        executeQuery(true);
      }
    };

    window.addEventListener('focus', handleFocus);
    return () => {
      window.removeEventListener('focus', handleFocus);
    };
  }, [refetchOnFocus, enabled, executeQuery]);

  return {
    data,
    error,
    isLoading,
    isError: error !== null,
    isSuccess: data !== null && error === null,
    isFetching,
    refetch,
  };
}

/**
 * Hook for mutations (POST, PUT, DELETE operations)
 */
export interface UseMutationOptions<TData, TVariables> {
  onSuccess?: (data: TData, variables: TVariables) => void;
  onError?: (error: ApiError, variables: TVariables) => void;
  onSettled?: (data: TData | null, error: ApiError | null, variables: TVariables) => void;
}

export interface UseMutationResult<TData, TVariables> {
  mutate: (variables: TVariables) => Promise<void>;
  mutateAsync: (variables: TVariables) => Promise<TData>;
  data: TData | null;
  error: ApiError | null;
  isLoading: boolean;
  isError: boolean;
  isSuccess: boolean;
  reset: () => void;
}

export function useMutation<TData = any, TVariables = any>(
  mutationFn: (variables: TVariables) => Promise<TData>,
  options: UseMutationOptions<TData, TVariables> = {}
): UseMutationResult<TData, TVariables> {
  const { onSuccess, onError, onSettled } = options;

  const [data, setData] = useState<TData | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);

  const isMountedRef = useRef<boolean>(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const reset = useCallback(() => {
    if (isMountedRef.current) {
      setData(null);
      setError(null);
      setIsLoading(false);
    }
  }, []);

  const mutateAsync = useCallback(
    async (variables: TVariables): Promise<TData> => {
      if (!isMountedRef.current) {
        throw new Error('Component unmounted');
      }

      setIsLoading(true);
      setError(null);

      try {
        const result = await mutationFn(variables);

        if (isMountedRef.current) {
          setData(result);
          setError(null);

          if (onSuccess) {
            onSuccess(result, variables);
          }

          if (onSettled) {
            onSettled(result, null, variables);
          }
        }

        return result;
      } catch (err) {
        const apiError = handleApiError(err);

        if (isMountedRef.current) {
          setError(apiError);

          if (onError) {
            onError(apiError, variables);
          }

          if (onSettled) {
            onSettled(null, apiError, variables);
          }
        }

        throw apiError;
      } finally {
        if (isMountedRef.current) {
          setIsLoading(false);
        }
      }
    },
    [mutationFn, onSuccess, onError, onSettled]
  );

  const mutate = useCallback(
    async (variables: TVariables): Promise<void> => {
      try {
        await mutateAsync(variables);
      } catch {
        // Error already handled in mutateAsync
      }
    },
    [mutateAsync]
  );

  return {
    mutate,
    mutateAsync,
    data,
    error,
    isLoading,
    isError: error !== null,
    isSuccess: data !== null && error === null,
    reset,
  };
}
