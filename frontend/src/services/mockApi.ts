// Mock API service for development and testing
// This provides mock data when the backend is not available

const mockApi = {
  getOrganization: () => {
    const trialStartDate = new Date();
    trialStartDate.setDate(trialStartDate.getDate() - 10); // Started 10 days ago
    const trialEndDate = new Date();
    trialEndDate.setDate(trialEndDate.getDate() + 4); // 4 days left

    return Promise.resolve({
      data: {
        id: '123',
        name: 'Test Agency',
        slug: 'test-agency',
        accountType: 'agency', // or 'company'
        trialStartDate: trialStartDate.toISOString(),
        trialEndDate: trialEndDate.toISOString(),
        isOnTrial: true,
        subscriptionStatus: 'trial',
        maxClients: 5,
      },
    });
  },

  getMe: () => {
    return Promise.resolve({
      data: {
        id: '456',
        email: 'user@example.com',
        firstName: 'John',
        lastName: 'Doe',
        role: 'admin',
        organizationId: '123',
      },
    });
  },

  getSubscription: () => {
    return Promise.resolve({
      data: {
        id: '789',
        planId: 'professional-agency',
        status: 'trial',
        trialEndsAt: new Date(Date.now() + 4 * 24 * 60 * 60 * 1000).toISOString(),
        currentPeriodEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      },
    });
  },

  getPlans: () => {
    return Promise.resolve({
      data: [
        {
          id: 'free',
          name: 'Free',
          priceMonthly: 0,
          priceYearly: 0,
          maxUsers: 1,
          maxPostsPerMonth: 10,
          maxSocialAccounts: 2,
        },
        {
          id: 'starter',
          name: 'Starter',
          priceMonthly: 29,
          priceYearly: 290,
          maxUsers: 3,
          maxPostsPerMonth: 100,
          maxSocialAccounts: 5,
        },
        {
          id: 'professional',
          name: 'Professional',
          priceMonthly: 99,
          priceYearly: 990,
          maxUsers: 10,
          maxPostsPerMonth: null, // unlimited
          maxSocialAccounts: 15,
        },
      ],
    });
  },
};

export default mockApi;