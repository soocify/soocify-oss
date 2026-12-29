import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import api from '@/services/api';
import { getOrganizations, saveOrganizations } from '@/services/auth';
import { fetchMe, fetchOrganization } from '@/services/identity';
import { getSession } from '@/services/auth';
import type { OrganizationMembership } from '@/types/auth';
import { LIVE_QUERY_OPTIONS, readLive, writeLive } from '@/lib/liveQueries';

// Query Keys - centralized for cache management
export const queryKeys = {
  user: ['user'] as const,
  organization: ['organization'] as const,
  myOrganizations: ['myOrganizations'] as const,
  engagements: ['engagements'] as const,
  clients: ['clients'] as const,
  client: (id: string) => ['client', id] as const,
  posts: (status?: string, clientId?: string) => ['posts', status, clientId] as const,
  accountPosts: (accountId: string, status: 'scheduled' | 'draft' | 'published') =>
    ['accountPosts', accountId, status] as const,
  post: (id: string) => ['post', id] as const,
  socialAccounts: ['socialAccounts'] as const,
  socialAccountsByClient: (clientId: string) => ['socialAccounts', 'client', clientId] as const,
  accountFollowers: (accountId: string, days: number) =>
    ['accountFollowers', accountId, days] as const,
  scheduledPosts: (startDate?: string, endDate?: string) => ['scheduledPosts', startDate, endDate] as const,
  contentPlans: ['contentPlans'] as const,
  contentCategories: ['contentCategories'] as const,
  metricSupport: ['metricSupport'] as const,
  inboxThreads: (limit?: number) => ['inboxThreads', limit] as const,
  analytics: (filters?: any) => ['analytics', filters] as const,
  permissions: ['permissions'] as const,
  credits: ['credits'] as const,
  platformOverview: ['platform', 'overview'] as const,
  platformOrganizations: (filters?: any) => ['platform', 'organizations', filters] as const,
  platformUsers: (filters?: any) => ['platform', 'users', filters] as const,
  auditLogs: (filters?: any) => ['platform', 'auditLogs', filters] as const,
};

// ============ USER QUERIES ============

export function useUser() {
  return useQuery({
    queryKey: queryKeys.user,
    queryFn: async () => {
      return fetchMe();
    },
    // Don't fetch if no token - use correct storage key
    enabled: typeof window !== 'undefined' && !!getSession(),
  });
}

export function useOrganization() {
  return useQuery({
    queryKey: queryKeys.organization,
    queryFn: async () => {
      return fetchOrganization();
    },
    enabled: typeof window !== 'undefined' && !!getSession(),
  });
}

export function useMyOrganizations() {
  return useQuery<OrganizationMembership[]>({
    queryKey: queryKeys.myOrganizations,
    queryFn: async () => {
      const response = await api.getMyOrganizations();
      const list: OrganizationMembership[] = response.data || [];
      saveOrganizations(list);
      return list;
    },
    placeholderData: () => (typeof window !== 'undefined' ? getOrganizations() : []),
    enabled: typeof window !== 'undefined' && !!getSession(),
  });
}

// ============ CLIENT QUERIES ============

export function useClients(options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: queryKeys.clients,
    queryFn: async () => {
      const response = await api.getClients();
      return response.data;
    },
    enabled: options?.enabled ?? true,
  });
}

export function useClient(clientId: string) {
  return useQuery({
    queryKey: queryKeys.client(clientId),
    queryFn: async () => {
      const response = await api.getClient(clientId);
      return response.data;
    },
    enabled: !!clientId,
  });
}

// ============ POST QUERIES ============

export function usePosts(params?: { status?: string; clientId?: string }) {
  return useQuery({
    queryKey: queryKeys.posts(params?.status, params?.clientId),
    queryFn: async () => {
      const response = await api.getPosts(params);
      const payload = response.data;
      if (Array.isArray(payload)) return payload;
      if (Array.isArray(payload?.posts)) return payload.posts;
      return [];
    },
    // Refreshed when anyone in the workspace changes a post (`org:changed` posts),
    // not on a timer or on every return to the tab.
    ...LIVE_QUERY_OPTIONS,
    // Lists for other filters are dropped after a while instead of kept for good.
    cacheTime: 10 * 60 * 1000,
  });
}

export function usePost(postId: string) {
  return useQuery({
    queryKey: queryKeys.post(postId),
    queryFn: async () => {
      const response = await api.getPost(postId);
      return response.data;
    },
    enabled: !!postId,
  });
}

export function useScheduledPosts(params?: { startDate?: string; endDate?: string; clientId?: string; status?: string }) {
  return useQuery({
    queryKey: queryKeys.scheduledPosts(params?.startDate, params?.endDate),
    queryFn: async () => {
      const response = await api.getScheduledPosts(params);
      return response.data;
    },
    ...LIVE_QUERY_OPTIONS,
    cacheTime: 10 * 60 * 1000,
  });
}

// ============ SOCIAL ACCOUNT QUERIES ============

export function useSocialAccounts() {
  return useQuery({
    queryKey: queryKeys.socialAccounts,
    queryFn: async () => {
      const response = await api.fetchSocialAccounts();
      return response.data || [];
    },
    enabled: typeof window !== 'undefined' && !!getSession(),
    // Kept until the server says accounts changed (`org:changed`, from a database
    // trigger on social_accounts), or a mutation here invalidates it. Saved across
    // reloads too, so opening the app draws the sidebar's channels at once.
    ...LIVE_QUERY_OPTIONS,
    initialData: () => readLive<any[]>(queryKeys.socialAccounts),
    onSuccess: (data: any[]) => writeLive(queryKeys.socialAccounts, data),
  });
}

export function useSocialAccountsByClient(clientId: string) {
  return useQuery({
    queryKey: queryKeys.socialAccountsByClient(clientId),
    queryFn: async () => {
      const response = await api.getSocialAccountsByClient(clientId);
      return response.data;
    },
    enabled: !!clientId,
  });
}

// ============ CLIENT MUTATIONS ============

export function useCreateClient() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (data: any) => {
      const response = await api.createClient(data);
      return response.data;
    },
    // OPTIMISTIC UPDATE - UI updates BEFORE API responds
    onMutate: async (newClient) => {
      // Cancel outgoing refetches
      await queryClient.cancelQueries({ queryKey: queryKeys.clients });

      // Snapshot previous value
      const previousClients = queryClient.getQueryData(queryKeys.clients);

      // Optimistically update cache with temporary ID
      const optimisticClient = {
        ...newClient,
        id: `temp-${Date.now()}`, // Temporary ID
        createdAt: new Date().toISOString(),
        isOptimistic: true, // Flag for UI
        isActive: true,
      };

      queryClient.setQueryData(queryKeys.clients, (old: any) =>
        [...(old || []), optimisticClient]
      );

      // Return context for rollback
      return { previousClients };
    },
    // On error, rollback
    onError: (err, newClient, context: any) => {
      if (context?.previousClients) {
        queryClient.setQueryData(queryKeys.clients, context.previousClients);
      }
    },
    // On success, update with real data
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.clients });
    },
  });
}

export function useUpdateClient() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ id, data }: { id: string; data: any }) => {
      const response = await api.updateClient(id, data);
      return response.data;
    },
    onMutate: async ({ id, data }) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.client(id) });
      await queryClient.cancelQueries({ queryKey: queryKeys.clients });

      const previousClient = queryClient.getQueryData(queryKeys.client(id));
      const previousClients = queryClient.getQueryData(queryKeys.clients);

      // Optimistically update single client
      queryClient.setQueryData(queryKeys.client(id), (old: any) => ({
        ...old,
        ...data,
      }));

      // Optimistically update clients list
      queryClient.setQueryData(queryKeys.clients, (old: any) =>
        (old || []).map((client: any) =>
          client.id === id ? { ...client, ...data } : client
        )
      );

      return { previousClient, previousClients };
    },
    onError: (err, { id }, context: any) => {
      if (context?.previousClient) {
        queryClient.setQueryData(queryKeys.client(id), context.previousClient);
      }
      if (context?.previousClients) {
        queryClient.setQueryData(queryKeys.clients, context.previousClients);
      }
    },
    onSuccess: (_, { id }) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.client(id) });
      queryClient.invalidateQueries({ queryKey: queryKeys.clients });
    },
  });
}

export function useDeleteClient() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (clientId: string) => {
      await api.deleteClient(clientId);
    },
    onMutate: async (clientId) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.clients });

      const previousClients = queryClient.getQueryData(queryKeys.clients);

      // Optimistically remove from list
      queryClient.setQueryData(queryKeys.clients, (old: any) =>
        (old || []).filter((client: any) => client.id !== clientId)
      );

      return { previousClients };
    },
    onError: (err, clientId, context: any) => {
      if (context?.previousClients) {
        queryClient.setQueryData(queryKeys.clients, context.previousClients);
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.clients });
    },
  });
}

export function useActivateClient() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (clientId: string) => {
      const response = await api.activateClient(clientId);
      return response.data;
    },
    onSuccess: (_, clientId) => {
      queryClient.invalidateQueries(queryKeys.client(clientId));
      queryClient.invalidateQueries(queryKeys.clients);
    },
  });
}

export function useDeactivateClient() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (clientId: string) => {
      const response = await api.deactivateClient(clientId);
      return response.data;
    },
    onSuccess: (_, clientId) => {
      queryClient.invalidateQueries(queryKeys.client(clientId));
      queryClient.invalidateQueries(queryKeys.clients);
    },
  });
}

// ============ POST MUTATIONS ============

export function useCreatePost() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (data: any) => {
      const response = await api.createPost(data);
      return response.data;
    },
    onMutate: async (newPost) => {
      // Cancel outgoing refetches
      await queryClient.cancelQueries({ queryKey: ['posts'] });

      // Snapshot previous value
      const previousPosts = queryClient.getQueryData(['posts']);

      // Optimistically update cache with temporary ID
      const optimisticPost = {
        ...newPost,
        id: `temp-${Date.now()}`,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        isOptimistic: true,
        status: newPost.status || 'draft',
      };

      queryClient.setQueryData(['posts'], (old: any) =>
        [...(old || []), optimisticPost]
      );

      return { previousPosts };
    },
    onError: (err, newPost, context: any) => {
      if (context?.previousPosts) {
        queryClient.setQueryData(['posts'], context.previousPosts);
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['posts'] });
    },
  });
}

export function useUpdatePost() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ id, data }: { id: string; data: any }) => {
      const response = await api.updatePost(id, data);
      return response.data;
    },
    onMutate: async ({ id, data }) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.post(id) });
      await queryClient.cancelQueries({ queryKey: ['posts'] });

      const previousPost = queryClient.getQueryData(queryKeys.post(id));
      const previousPosts = queryClient.getQueryData(['posts']);

      // Optimistically update single post
      queryClient.setQueryData(queryKeys.post(id), (old: any) => ({
        ...old,
        ...data,
        updatedAt: new Date().toISOString(),
      }));

      // Optimistically update posts list
      queryClient.setQueryData(['posts'], (old: any) =>
        (old || []).map((post: any) =>
          post.id === id ? { ...post, ...data, updatedAt: new Date().toISOString() } : post
        )
      );

      return { previousPost, previousPosts };
    },
    onError: (err, { id }, context: any) => {
      if (context?.previousPost) {
        queryClient.setQueryData(queryKeys.post(id), context.previousPost);
      }
      if (context?.previousPosts) {
        queryClient.setQueryData(['posts'], context.previousPosts);
      }
    },
    onSuccess: (_, { id }) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.post(id) });
      queryClient.invalidateQueries({ queryKey: ['posts'] });
    },
  });
}

export function useDeletePost() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (postId: string) => {
      await api.deletePost(postId);
    },
    onMutate: async (postId) => {
      await queryClient.cancelQueries({ queryKey: ['posts'] });

      const previousPosts = queryClient.getQueryData(['posts']);

      // Optimistically remove from list
      queryClient.setQueryData(['posts'], (old: any) =>
        (old || []).filter((post: any) => post.id !== postId)
      );

      return { previousPosts };
    },
    onError: (err, postId, context: any) => {
      if (context?.previousPosts) {
        queryClient.setQueryData(['posts'], context.previousPosts);
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['posts'] });
    },
  });
}

export function useDeleteScheduledPost() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (postId: string) => {
      await api.deleteScheduledPost(postId);
    },
    onSuccess: () => {
      queryClient.invalidateQueries(['posts']);
      queryClient.invalidateQueries(['scheduledPosts']);
    },
  });
}

export function useSchedulePost() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (data: any) => {
      const response = await api.schedulePost(data);
      return response.data;
    },
    onMutate: async (data) => {
      await queryClient.cancelQueries({ queryKey: ['posts'] });
      await queryClient.cancelQueries({ queryKey: ['scheduledPosts'] });

      const previousPosts = queryClient.getQueryData(['posts']);
      const previousScheduledPosts = queryClient.getQueryData(['scheduledPosts']);

      // Optimistically add to scheduled posts
      const optimisticScheduledPost = {
        ...data,
        id: `temp-${Date.now()}`,
        status: 'scheduled',
        createdAt: new Date().toISOString(),
        isOptimistic: true,
      };

      queryClient.setQueryData(['scheduledPosts'], (old: any) =>
        [...(old || []), optimisticScheduledPost]
      );

      return { previousPosts, previousScheduledPosts };
    },
    onError: (err, data, context: any) => {
      if (context?.previousPosts) {
        queryClient.setQueryData(['posts'], context.previousPosts);
      }
      if (context?.previousScheduledPosts) {
        queryClient.setQueryData(['scheduledPosts'], context.previousScheduledPosts);
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['posts'] });
      queryClient.invalidateQueries({ queryKey: ['scheduledPosts'] });
    },
  });
}

export function useSubmitForApproval() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ postId, data }: { postId: string; data?: any }) => {
      const response = await api.submitForApproval(postId, data);
      return response.data;
    },
    onMutate: async ({ postId }) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.post(postId) });
      await queryClient.cancelQueries({ queryKey: ['posts'] });

      const previousPost = queryClient.getQueryData(queryKeys.post(postId));
      const previousPosts = queryClient.getQueryData(['posts']);

      // Optimistically update status
      queryClient.setQueryData(queryKeys.post(postId), (old: any) => ({
        ...old,
        status: 'pending_approval',
        submittedAt: new Date().toISOString(),
      }));

      queryClient.setQueryData(['posts'], (old: any) =>
        (old || []).map((post: any) =>
          post.id === postId ? { ...post, status: 'pending_approval', submittedAt: new Date().toISOString() } : post
        )
      );

      return { previousPost, previousPosts };
    },
    onError: (err, { postId }, context: any) => {
      if (context?.previousPost) {
        queryClient.setQueryData(queryKeys.post(postId), context.previousPost);
      }
      if (context?.previousPosts) {
        queryClient.setQueryData(['posts'], context.previousPosts);
      }
    },
    onSuccess: (_, { postId }) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.post(postId) });
      queryClient.invalidateQueries({ queryKey: ['posts'] });
    },
  });
}

export function useApprovePost() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ postId, data }: { postId: string; data?: any }) => {
      const response = await api.approvePost(postId, data);
      return response.data;
    },
    onMutate: async ({ postId }) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.post(postId) });
      await queryClient.cancelQueries({ queryKey: ['posts'] });

      const previousPost = queryClient.getQueryData(queryKeys.post(postId));
      const previousPosts = queryClient.getQueryData(['posts']);

      // Optimistically update status
      queryClient.setQueryData(queryKeys.post(postId), (old: any) => ({
        ...old,
        status: 'approved',
        approvedAt: new Date().toISOString(),
      }));

      queryClient.setQueryData(['posts'], (old: any) =>
        (old || []).map((post: any) =>
          post.id === postId ? { ...post, status: 'approved', approvedAt: new Date().toISOString() } : post
        )
      );

      return { previousPost, previousPosts };
    },
    onError: (err, { postId }, context: any) => {
      if (context?.previousPost) {
        queryClient.setQueryData(queryKeys.post(postId), context.previousPost);
      }
      if (context?.previousPosts) {
        queryClient.setQueryData(['posts'], context.previousPosts);
      }
    },
    onSuccess: (_, { postId }) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.post(postId) });
      queryClient.invalidateQueries({ queryKey: ['posts'] });
    },
  });
}

export function useRejectPost() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ postId, data }: { postId: string; data: any }) => {
      const response = await api.rejectPost(postId, data);
      return response.data;
    },
    onMutate: async ({ postId, data }) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.post(postId) });
      await queryClient.cancelQueries({ queryKey: ['posts'] });

      const previousPost = queryClient.getQueryData(queryKeys.post(postId));
      const previousPosts = queryClient.getQueryData(['posts']);

      // Optimistically update status
      queryClient.setQueryData(queryKeys.post(postId), (old: any) => ({
        ...old,
        status: 'rejected',
        rejectedAt: new Date().toISOString(),
        rejectionReason: data.reason,
      }));

      queryClient.setQueryData(['posts'], (old: any) =>
        (old || []).map((post: any) =>
          post.id === postId ? { ...post, status: 'rejected', rejectedAt: new Date().toISOString(), rejectionReason: data.reason } : post
        )
      );

      return { previousPost, previousPosts };
    },
    onError: (err, { postId }, context: any) => {
      if (context?.previousPost) {
        queryClient.setQueryData(queryKeys.post(postId), context.previousPost);
      }
      if (context?.previousPosts) {
        queryClient.setQueryData(['posts'], context.previousPosts);
      }
    },
    onSuccess: (_, { postId }) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.post(postId) });
      queryClient.invalidateQueries({ queryKey: ['posts'] });
    },
  });
}

// ============ SOCIAL ACCOUNT MUTATIONS ============

export function useConnectSocialAccount() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (data: {
      platform: string;
      accountName: string;
      accountId: string;
      accessToken: string;
      refreshToken?: string;
    }) => {
      const response = await api.connectSocialAccount(data);
      return response.data;
    },
    onMutate: async (newAccount) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.socialAccounts });

      const previousAccounts = queryClient.getQueryData(queryKeys.socialAccounts);

      // Optimistically add new account
      const optimisticAccount = {
        ...newAccount,
        id: `temp-${Date.now()}`,
        isConnected: true,
        connectedAt: new Date().toISOString(),
        isOptimistic: true,
      };

      queryClient.setQueryData(queryKeys.socialAccounts, (old: any) =>
        [...(old || []), optimisticAccount]
      );

      return { previousAccounts };
    },
    onError: (err, newAccount, context: any) => {
      if (context?.previousAccounts) {
        queryClient.setQueryData(queryKeys.socialAccounts, context.previousAccounts);
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.socialAccounts });
    },
  });
}

export function useDisconnectSocialAccount() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (accountId: string) => {
      await api.disconnectSocialAccount(accountId);
    },
    onMutate: async (accountId) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.socialAccounts });

      const previousAccounts = queryClient.getQueryData(queryKeys.socialAccounts);

      // Optimistically remove account
      queryClient.setQueryData(queryKeys.socialAccounts, (old: any) =>
        (old || []).filter((account: any) => account.id !== accountId)
      );

      return { previousAccounts };
    },
    onError: (err, accountId, context: any) => {
      if (context?.previousAccounts) {
        queryClient.setQueryData(queryKeys.socialAccounts, context.previousAccounts);
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.socialAccounts });
    },
  });
}

// ============ CONTENT PLAN MUTATIONS ============

export function useCreateContentPlan() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (data: {
      plannedDate: string | Date;
      clientId?: string;
      title?: string;
      description?: string;
      platforms?: string[];
      timezone?: string;
      frequency?: string;
      frequencyDetails?: Record<string, any>;
      endDate?: string | Date;
    }) => {
      const response = await api.createContentPlan(data);
      return response.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries(queryKeys.contentPlans);
    },
  });
}

export function useUpdateContentPlan() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ planId, data }: {
      planId: string;
      data: {
        plannedDate?: Date;
        title?: string;
        description?: string;
        platforms?: string[];
        timezone?: string;
        frequency?: string;
        frequencyDetails?: Record<string, any>;
        endDate?: Date;
      }
    }) => {
      const response = await api.updateContentPlan(planId, data);
      return response.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries(queryKeys.contentPlans);
    },
  });
}

export function useDeleteContentPlan() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (planId: string) => {
      await api.deleteContentPlan(planId);
    },
    onSuccess: () => {
      queryClient.invalidateQueries(queryKeys.contentPlans);
    },
  });
}

export function useFulfillContentPlan() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ planId, postId }: { planId: string; postId: string }) => {
      const response = await api.fulfillContentPlan(planId, postId);
      return response.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries(queryKeys.contentPlans);
    },
  });
}

// ============ ANALYTICS QUERIES ============

export function useAnalytics(params?: any, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: queryKeys.analytics(params),
    queryFn: async () => {
      const response = await api.getAnalytics(params);
      return response.data;
    },
    enabled: options?.enabled ?? true,
    // Metrics move when a sync runs, and the sync refetches them itself. Reusing an
    // answer for a while makes going back and forth between channels free.
    staleTime: 10 * 60 * 1000,
    refetchOnWindowFocus: false,
  });
}

export function usePostAnalytics(postId: string) {
  return useQuery({
    queryKey: ['analytics', 'post', postId],
    queryFn: async () => {
      const response = await api.getPostAnalytics(postId);
      return response.data;
    },
    enabled: !!postId,
  });
}

// ============ USER & ORGANIZATION MUTATIONS ============

export function useUpdateOrganization() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (data: any) => {
      const response = await api.updateOrganization(data);
      return response.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries(queryKeys.organization);
    },
  });
}

export function useUpdateUser() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ id, data }: { id: string; data: any }) => {
      const response = await api.updateUser(id, data);
      return response.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries(queryKeys.user);
    },
  });
}

export function useInviteUser() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (data: {
      email: string;
      firstName: string;
      lastName: string;
      role: string;
      organizationId?: string;
    }) => {
      const response = await api.inviteUser(data);
      return response.data;
    },
    onSuccess: () => {
      // Invalidate users list if you have one
      queryClient.invalidateQueries(['users']);
    },
  });
}

// ============ MEDIA MUTATIONS ============

export function useUploadMedia() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (file: File) => {
      const response = await api.uploadMedia(file);
      return response.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries(['media']);
    },
  });
}

export function useDeleteMedia() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (id: string) => {
      await api.deleteMedia(id);
    },
    onSuccess: () => {
      queryClient.invalidateQueries(['media']);
    },
  });
}

// ============ PLATFORM ADMIN QUERIES ============

/**
 * Get platform overview statistics.
 * Kept until the server pushes `platform:changed` (see RealtimeProvider); no polling.
 */
export function usePlatformOverview() {
  return useQuery({
    queryKey: queryKeys.platformOverview,
    queryFn: async () => {
      // There is no single platform-overview endpoint yet, so this is assembled
      // from the lists that do exist. The shape is the one the dashboard reads —
      // it used to return two bare totals, which every panel on the page then
      // failed to find.
      const [orgsResponse, usersResponse, postsResponse] = await Promise.all([
        api.getAllOrganizations({ limit: 1 }),
        api.getAllPlatformUsers({ limit: 1 }),
        api.getPosts({ limit: 1 }).catch(() => ({ data: { meta: { total: 0 } } })),
      ]);

      const organizations = orgsResponse.data?.total ?? (orgsResponse.data as any)?.meta?.total ?? 0;
      const users = usersResponse.data?.total ?? (usersResponse.data as any)?.meta?.total ?? 0;
      const posts = (postsResponse.data as any)?.meta?.total ?? postsResponse.data?.total ?? 0;

      // Every field the dashboard reads, present and zeroed where the API has no
      // answer yet: a missing number renders as an empty panel, an invented one
      // renders as a figure somebody will quote in a meeting.
      return {
        organizations: { total: organizations, active: organizations, growth: 0 },
        users: { total: users, active: users, growth: 0 },
        posts: { total: posts, published: posts, growth: 0 },
        clients: { total: 0, active: 0, growth: 0 },
        socialAccounts: { total: 0, active: 0, growth: 0 },
        revenue: { total: 0, monthly: 0, growth: 0 },
      };
    },
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
}

/**
 * Get all organizations with filters
 */
export function useOrganizationsAdmin(filters?: {
  page?: number;
  limit?: number;
  search?: string;
  accountType?: string;
  status?: string;
}) {
  return useQuery({
    queryKey: queryKeys.platformOrganizations(filters),
    queryFn: async () => {
      const response = await api.getAllOrganizations(filters || {});
      return response.data;
    },
  });
}

/**
 * Get all users across platform with filters
 */
export function useUsersAdmin(filters?: {
  page?: number;
  limit?: number;
  search?: string;
  organizationId?: string;
  role?: string;
}) {
  return useQuery({
    queryKey: queryKeys.platformUsers(filters),
    queryFn: async () => {
      const response = await api.getAllPlatformUsers(filters || {});
      return response.data;
    },
  });
}

/**
 * Get audit logs with filters
 */
export function useAuditLogs(filters?: {
  page?: number;
  limit?: number;
  userId?: string;
  action?: string;
}) {
  return useQuery({
    queryKey: queryKeys.auditLogs(filters),
    queryFn: async () => {
      const response = await api.getAuditLogs(filters || {});
      return response.data;
    },
  });
}

// ============ PLATFORM ADMIN MUTATIONS ============

/**
 * Suspend an organization
 */
export function useSuspendOrganization() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ orgId, reason }: { orgId: string; reason: string }) => {
      // Use the status update endpoint with isActive: false
      const response = await api.updateOrganizationStatus(orgId, false);
      return response.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['platform', 'organizations'] });
      queryClient.invalidateQueries({ queryKey: queryKeys.platformOverview });
    },
  });
}

/**
 * Activate an organization
 */
export function useActivateOrganization() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (orgId: string) => {
      // Use the status update endpoint with isActive: true
      const response = await api.updateOrganizationStatus(orgId, true);
      return response.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['platform', 'organizations'] });
      queryClient.invalidateQueries({ queryKey: queryKeys.platformOverview });
    },
  });
}

/**
 * Update organization status (activate/deactivate)
 */
export function useUpdateOrganizationStatus() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ orgId, isActive }: { orgId: string; isActive: boolean }) => {
      const response = await api.updateOrganizationStatus(orgId, isActive);
      return response.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['platform', 'organizations'] });
      queryClient.invalidateQueries({ queryKey: queryKeys.platformOverview });
    },
  });
}

/**
 * Create platform admin user
 */
export function useCreatePlatformAdmin() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (data: {
      email: string;
      firstName: string;
      lastName: string;
      password: string;
      role: 'super_admin' | 'admin';
    }) => {
      const response = await api.createPlatformAdmin(data);
      return response.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['platform', 'users'] });
    },
  });
}

/**
 * Delete platform admin user
 */
export function useDeletePlatformAdmin() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (userId: string) => {
      await api.deletePlatformAdmin(userId);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['platform', 'users'] });
    },
  });
}

/**
 * Update platform user status
 */
export function useUpdatePlatformUserStatus() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ userId, isActive }: { userId: string; isActive: boolean }) => {
      const response = await api.updatePlatformUserStatus(userId, isActive);
      return response.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['platform', 'users'] });
    },
  });
}

/**
 * Update platform user role
 */
export function useUpdatePlatformUserRole() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ userId, role }: { userId: string; role: string }) => {
      const response = await api.updatePlatformUserRole(userId, role);
      return response.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['platform', 'users'] });
    },
  });
}

// ============ CHANNEL / CONTENT QUERIES ============

export function useAccountPosts(accountId: string, status: 'scheduled' | 'draft' | 'published') {
  return useQuery<any[]>({
    queryKey: queryKeys.accountPosts(accountId, status),
    queryFn: async () => {
      const response = await api.getAccountPosts(accountId, status);
      return response.data || [];
    },
    enabled: !!accountId,
    // Refreshed when anyone changes a post (`org:changed` posts), not on every visit.
    ...LIVE_QUERY_OPTIONS,
    cacheTime: 10 * 60 * 1000,
  });
}

export function useContentPlans(
  params: Record<string, any> = {},
  options?: { enabled?: boolean },
) {
  return useQuery<any[]>({
    queryKey: [...queryKeys.contentPlans, params],
    queryFn: async () => {
      const response = await api.getContentPlans(params);
      return response.data || [];
    },
    enabled: options?.enabled ?? true,
  });
}

export function useContentCategories(options?: { enabled?: boolean }) {
  return useQuery<any[]>({
    queryKey: queryKeys.contentCategories,
    queryFn: async () => {
      const response = await api.getContentCategories();
      return response.data || [];
    },
    enabled: options?.enabled ?? true,
  });
}

export function useAccountFollowers(accountId: string, days: number, enabled = true) {
  return useQuery({
    queryKey: queryKeys.accountFollowers(accountId, days),
    queryFn: async () => {
      const response = await api.getAccountFollowers(accountId, days);
      return response.data;
    },
    enabled: enabled && !!accountId,
    // Daily snapshots: a sync refetches them; otherwise they cannot have moved.
    staleTime: 10 * 60 * 1000,
    refetchOnWindowFocus: false,
  });
}

export function useMetricSupport(enabled = true) {
  return useQuery<Record<string, any>>({
    queryKey: queryKeys.metricSupport,
    queryFn: async () => {
      const { data } = await api.getMetricSupport();
      return data?.data || data || {};
    },
    enabled,
  });
}

export function useInboxThreads(limit = 50, enabled = true) {
  return useQuery<any[]>({
    queryKey: queryKeys.inboxThreads(limit),
    queryFn: async () => {
      const response = await api.getInboxThreads({ limit });
      return response.data?.data || response.data?.threads || [];
    },
    enabled,
  });
}
