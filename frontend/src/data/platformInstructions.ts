export interface PlatformInstruction {
  platform: string;
  name: string;
  oauthSupported: boolean;
  manualSupported: boolean;
  steps: {
    title: string;
    description: string;
    link?: string;
    image?: string;
  }[];
  requiredFields: {
    field: string;
    label: string;
    description: string;
    required: boolean;
  }[];
  notes: string[];
}

export const platformInstructions: Record<string, PlatformInstruction> = {
  facebook: {
    platform: 'facebook',
    name: 'Facebook',
    oauthSupported: true,
    manualSupported: true,
    steps: [
      {
        title: 'Go to Facebook Developers',
        description: 'Visit developers.facebook.com and sign in with your Facebook account',
        link: 'https://developers.facebook.com',
      },
      {
        title: 'Create or Select Your App',
        description: 'Create a new app or select an existing one from My Apps dashboard',
      },
      {
        title: 'Navigate to Tools',
        description: 'Go to Tools > Graph API Explorer',
        link: 'https://developers.facebook.com/tools/explorer/',
      },
      {
        title: 'Select Your App',
        description: 'Choose your app from the dropdown menu',
      },
      {
        title: 'Generate Access Token',
        description: 'Click "Generate Access Token" and select the following permissions: pages_manage_posts, pages_read_engagement, pages_show_list',
      },
      {
        title: 'Copy the Token',
        description: 'Copy the generated access token and paste it below',
      },
    ],
    requiredFields: [
      {
        field: 'accessToken',
        label: 'Access Token',
        description: 'Your Facebook Page Access Token',
        required: true,
      },
      {
        field: 'pageId',
        label: 'Page ID',
        description: 'The ID of your Facebook Page (found in Page settings)',
        required: true,
      },
      {
        field: 'pageName',
        label: 'Page Name',
        description: 'Display name for this account',
        required: false,
      },
    ],
    notes: [
      'Facebook can only publish to Pages. Meta removed personal-profile posting from the API in 2018, so a personal timeline cannot be connected here or in any other scheduling tool.',
      'If you only have a personal profile, create a Page (it is free and stays linked to your profile) and connect that.',
      'The token will expire in 60 days by default. Use OAuth for permanent access.',
      'Make sure you have admin access to the Facebook Page.',
      'You need a Facebook Developer account to generate tokens.',
    ],
  },
  instagram: {
    platform: 'instagram',
    name: 'Instagram',
    oauthSupported: true,
    manualSupported: true,
    steps: [
      {
        title: 'Convert to Business Account',
        description: 'Ensure your Instagram account is converted to a Business or Creator account',
      },
      {
        title: 'Connect to Facebook Page',
        description: 'Link your Instagram Business account to a Facebook Page',
      },
      {
        title: 'Go to Facebook Developers',
        description: 'Visit developers.facebook.com and sign in',
        link: 'https://developers.facebook.com',
      },
      {
        title: 'Access Graph API Explorer',
        description: 'Navigate to Tools > Graph API Explorer',
        link: 'https://developers.facebook.com/tools/explorer/',
      },
      {
        title: 'Select Permissions',
        description: 'Request these permissions: instagram_business_basic, instagram_business_content_publish (Updated Jan 2025)',
      },
      {
        title: 'Get Instagram Business Account ID',
        description: 'Use the API call: GET /me/accounts?fields=instagram_business_account',
      },
      {
        title: 'Copy Access Token',
        description: 'Copy the access token and Instagram Business Account ID',
      },
    ],
    requiredFields: [
      {
        field: 'accessToken',
        label: 'Access Token',
        description: 'Your Instagram Business Account Access Token',
        required: true,
      },
      {
        field: 'instagramBusinessAccountId',
        label: 'Instagram Business Account ID',
        description: 'The ID of your Instagram Business Account',
        required: true,
      },
      {
        field: 'username',
        label: 'Username',
        description: 'Your Instagram username (for display)',
        required: false,
      },
    ],
    notes: [
      'Instagram requires a Business or Creator account.',
      'Your Instagram must be linked to a Facebook Page.',
      'Content publishing requires Instagram Business account.',
    ],
  },
  twitter: {
    platform: 'twitter',
    name: 'Twitter/X',
    oauthSupported: true,
    manualSupported: true,
    steps: [
      {
        title: 'Visit Twitter Developer Portal',
        description: 'Go to developer.x.com and sign in',
        link: 'https://developer.x.com',
      },
      {
        title: 'Create a Project and App',
        description: 'Create a new project and app, or select an existing one',
      },
      {
        title: 'Navigate to Keys and Tokens',
        description: 'Go to your app settings and find "Keys and tokens" section',
      },
      {
        title: 'Generate Access Token',
        description: 'Under "Authentication Tokens", generate Access Token and Secret with Read and Write permissions',
      },
      {
        title: 'Save All Keys',
        description: 'Copy and save: API Key, API Secret, Access Token, and Access Token Secret',
      },
    ],
    requiredFields: [
      {
        field: 'apiKey',
        label: 'API Key',
        description: 'Your Twitter App API Key',
        required: true,
      },
      {
        field: 'apiSecret',
        label: 'API Secret',
        description: 'Your Twitter App API Secret',
        required: true,
      },
      {
        field: 'accessToken',
        label: 'Access Token',
        description: 'Your Twitter Access Token',
        required: true,
      },
      {
        field: 'accessTokenSecret',
        label: 'Access Token Secret',
        description: 'Your Twitter Access Token Secret',
        required: true,
      },
    ],
    notes: [
      'Twitter API v2 requires Essential access or higher.',
      'Free tier has limited tweet posting (1,500 tweets/month).',
      'Make sure your app has Read and Write permissions.',
    ],
  },
  linkedin: {
    platform: 'linkedin',
    name: 'LinkedIn',
    oauthSupported: true,
    manualSupported: true,
    steps: [
      {
        title: 'Visit LinkedIn Developers',
        description: 'Go to linkedin.com/developers and sign in',
        link: 'https://www.linkedin.com/developers/',
      },
      {
        title: 'Create an App',
        description: 'Click "Create app" and fill in the required information',
      },
      {
        title: 'Verify Your App',
        description: 'Complete app verification by associating it with a LinkedIn Page',
      },
      {
        title: 'Request Products',
        description: 'Request access to "Share on LinkedIn" and "Sign In with LinkedIn" products',
      },
      {
        title: 'Get Access Token',
        description: 'Go to Auth tab, use OAuth 2.0 tools to generate a 60-day access token',
      },
      {
        title: 'Copy Credentials',
        description: 'Copy the Client ID, Client Secret, and Access Token',
      },
    ],
    requiredFields: [
      {
        field: 'clientId',
        label: 'Client ID',
        description: 'Your LinkedIn App Client ID',
        required: true,
      },
      {
        field: 'clientSecret',
        label: 'Client Secret',
        description: 'Your LinkedIn App Client Secret',
        required: true,
      },
      {
        field: 'accessToken',
        label: 'Access Token',
        description: 'Your LinkedIn Access Token',
        required: true,
      },
      {
        field: 'organizationId',
        label: 'Organization ID',
        description: 'LinkedIn Company Page ID (optional for company pages)',
        required: false,
      },
    ],
    notes: [
      'LinkedIn tokens expire after 60 days.',
      'Company page posting requires page admin access.',
      'API access may require app review for some features.',
    ],
  },
  tiktok: {
    platform: 'tiktok',
    name: 'TikTok',
    oauthSupported: true,
    manualSupported: true,
    steps: [
      {
        title: 'Visit TikTok Developers',
        description: 'Go to developers.tiktok.com and sign in',
        link: 'https://developers.tiktok.com',
      },
      {
        title: 'Create an App',
        description: 'Create a new app in the developer dashboard',
      },
      {
        title: 'Configure Products',
        description: 'Add "Login Kit" and "Content Posting API" products to your app',
      },
      {
        title: 'Submit for Review',
        description: 'Submit your app for review to get production access',
      },
      {
        title: 'Generate Access Token',
        description: 'Once approved, use OAuth flow or generate long-lived token',
      },
      {
        title: 'Copy Credentials',
        description: 'Copy your Client Key, Client Secret, and Access Token',
      },
    ],
    requiredFields: [
      {
        field: 'clientKey',
        label: 'Client Key',
        description: 'Your TikTok App Client Key',
        required: true,
      },
      {
        field: 'clientSecret',
        label: 'Client Secret',
        description: 'Your TikTok App Client Secret',
        required: true,
      },
      {
        field: 'accessToken',
        label: 'Access Token',
        description: 'Your TikTok Access Token',
        required: true,
      },
    ],
    notes: [
      'TikTok Content Posting API requires app review.',
      'Video uploads have specific format requirements.',
      'Business account recommended for analytics access.',
    ],
  },
  youtube: {
    platform: 'youtube',
    name: 'YouTube',
    oauthSupported: true,
    manualSupported: true,
    steps: [
      {
        title: 'Go to Google Cloud Console',
        description: 'Visit console.cloud.google.com and sign in',
        link: 'https://console.cloud.google.com',
      },
      {
        title: 'Create or Select Project',
        description: 'Create a new project or select an existing one',
      },
      {
        title: 'Enable YouTube Data API',
        description: 'Search for "YouTube Data API v3" and enable it',
      },
      {
        title: 'Create Credentials',
        description: 'Go to Credentials, create OAuth 2.0 Client ID',
      },
      {
        title: 'Configure OAuth Consent',
        description: 'Set up OAuth consent screen with necessary scopes',
      },
      {
        title: 'Generate Refresh Token',
        description: 'Use OAuth Playground to get refresh token with youtube.upload scope',
        link: 'https://developers.google.com/oauthplayground',
      },
    ],
    requiredFields: [
      {
        field: 'clientId',
        label: 'Client ID',
        description: 'Your Google OAuth Client ID',
        required: true,
      },
      {
        field: 'clientSecret',
        label: 'Client Secret',
        description: 'Your Google OAuth Client Secret',
        required: true,
      },
      {
        field: 'refreshToken',
        label: 'Refresh Token',
        description: 'Your YouTube Refresh Token',
        required: true,
      },
      {
        field: 'channelId',
        label: 'Channel ID',
        description: 'Your YouTube Channel ID',
        required: true,
      },
    ],
    notes: [
      'YouTube requires Google Cloud Platform account.',
      'API has daily quota limits (10,000 units/day by default).',
      'Video uploads consume significant quota units.',
    ],
  },
  threads: {
    platform: 'threads',
    name: 'Threads',
    oauthSupported: true,
    manualSupported: true,
    steps: [
      {
        title: 'Open the Meta App Dashboard',
        description: 'Sign in at developers.facebook.com and open the app you want to use',
        link: 'https://developers.facebook.com/apps',
      },
      {
        title: 'Add the Threads API product',
        description:
          'Add "Threads API" to the app. It is separate from the Instagram product, with its own app ID and secret.',
      },
      {
        title: 'Link a Threads profile',
        description:
          'Under Threads API > Settings, add your Threads profile as a tester and accept the invite from the Threads app.',
      },
      {
        title: 'Request the permissions',
        description:
          'Enable threads_basic, threads_content_publish and threads_manage_insights for the app.',
      },
      {
        title: 'Generate a token',
        description:
          'Use the Threads API token generator to produce a long-lived access token and paste it below.',
      },
    ],
    requiredFields: [
      {
        field: 'accessToken',
        label: 'Access Token',
        description: 'Long-lived Threads access token',
        required: true,
      },
    ],
    notes: [
      'Threads posts are capped at 500 characters.',
      'Long-lived tokens last 60 days and are refreshed automatically while the account stays connected.',
      'Only Threads profiles added as testers can be used until the app passes review.',
    ],
  },
  pinterest: {
    platform: 'pinterest',
    name: 'Pinterest',
    oauthSupported: true,
    manualSupported: true,
    steps: [
      {
        title: 'Open the Pinterest developer portal',
        description: 'Sign in with a Pinterest business account at developers.pinterest.com',
        link: 'https://developers.pinterest.com/apps/',
      },
      {
        title: 'Create an app',
        description: 'Create an app and note its App ID and App Secret',
      },
      {
        title: 'Add the redirect URI',
        description:
          'Register {API_URL}/api/v1/social-accounts/pinterest/callback as a redirect URI on the app.',
      },
      {
        title: 'Request scopes',
        description: 'Enable boards:read, boards:write, pins:read, pins:write and user_accounts:read',
      },
      {
        title: 'Generate a token',
        description: 'Use the portal\'s token generator, then paste the access token below',
      },
    ],
    requiredFields: [
      {
        field: 'accessToken',
        label: 'Access Token',
        description: 'Pinterest access token',
        required: true,
      },
    ],
    notes: [
      'Every Pin needs an image — Pinterest rejects text-only posts.',
      'A board is required; the first board on the account is used unless one is chosen on the post.',
      'Trial apps can only publish to boards owned by the app owner until Pinterest approves standard access.',
    ],
  },
  bluesky: {
    platform: 'bluesky',
    name: 'Bluesky',
    oauthSupported: true,
    manualSupported: true,
    steps: [
      {
        title: 'Open Bluesky settings',
        description: 'In the Bluesky app or on bsky.app, go to Settings > Privacy and security',
        link: 'https://bsky.app/settings/app-passwords',
      },
      {
        title: 'Create an app password',
        description:
          'Choose "App passwords", add one, and name it something you will recognise (for example "Soocify").',
      },
      {
        title: 'Copy the password',
        description:
          'Bluesky shows the password once, in the form xxxx-xxxx-xxxx-xxxx. Copy it before closing the dialog.',
      },
      {
        title: 'Connect',
        description: 'Enter your handle and that app password below',
      },
    ],
    requiredFields: [
      {
        field: 'identifier',
        label: 'Handle',
        description: 'Your Bluesky handle, e.g. yourname.bsky.social',
        required: true,
      },
      {
        field: 'appPassword',
        label: 'App Password',
        description: 'The app password generated in Bluesky settings',
        required: true,
      },
    ],
    notes: [
      'An app password is not your account password, and can be revoked at any time from Bluesky settings.',
      'Posts are capped at 300 characters, up to 4 images, or 1 video (up to 10 minutes / 300 MB).',
      'Self-hosted PDS accounts can override the service URL when connecting.',
    ],
  },
  mastodon: {
    platform: 'mastodon',
    name: 'Mastodon',
    oauthSupported: true,
    manualSupported: true,
    steps: [
      {
        title: 'Open your instance settings',
        description:
          'Mastodon is federated, so the app lives on your own instance. Go to Preferences > Development on that server.',
      },
      {
        title: 'Create a new application',
        description:
          'Name it, set the redirect URI to {API_URL}/api/v1/social-accounts/mastodon/callback, and tick the read and write scopes.',
      },
      {
        title: 'Copy the credentials',
        description:
          'The app page shows a client key, client secret and "Your access token" — the access token is enough to connect here.',
      },
    ],
    requiredFields: [
      {
        field: 'accessToken',
        label: 'Access Token',
        description: 'The access token shown on your Mastodon application page',
        required: true,
      },
      {
        field: 'instanceUrl',
        label: 'Instance URL',
        description: 'The server your account lives on, e.g. https://mastodon.social',
        required: true,
      },
    ],
    notes: [
      'Mastodon access tokens do not expire, but revoking the app in your instance settings disconnects it immediately.',
      'The default character limit is 500, though some instances raise it.',
      'Media is uploaded to your own instance, so its file size limits apply.',
    ],
  },
  whatsapp: {
    platform: 'whatsapp',
    name: 'WhatsApp Business',
    oauthSupported: false,
    manualSupported: true,
    steps: [
      {
        title: 'Add WhatsApp to your Meta app',
        description:
          'In the Meta app dashboard, add the WhatsApp product. You get a test number straight away; a real number is added under API Setup.',
        link: 'https://developers.facebook.com/apps',
      },
      {
        title: 'Copy the Phone number ID',
        description:
          'WhatsApp -> API Setup shows a Phone number ID next to the number. That is the ID to paste below, not the phone number itself.',
      },
      {
        title: 'Create a permanent token',
        description:
          'Business Settings -> System users -> Add, give it the whatsapp_business_messaging and whatsapp_business_management permissions, then generate a token that does not expire. The 24-hour token on the setup page is fine for testing only.',
        link: 'https://business.facebook.com/settings/system-users',
      },
      {
        title: 'Point the webhook at Soocify',
        description:
          'WhatsApp -> Configuration -> Webhook: set the callback to {API_URL}/api/v1/webhooks/meta with your verify token, and subscribe to the "messages" field.',
      },
    ],
    requiredFields: [
      {
        field: 'accountId',
        label: 'Phone number ID',
        description: 'From WhatsApp -> API Setup. A long number, not the phone number.',
        required: true,
      },
      {
        field: 'accessToken',
        label: 'Access Token',
        description: 'System user token with the two WhatsApp permissions',
        required: true,
      },
      {
        field: 'wabaId',
        label: 'WhatsApp Business Account ID',
        description: 'Optional. Shown above the phone number ID on the same page.',
        required: false,
      },
    ],
    notes: [
      'WhatsApp has no feed — nothing is published to it. The connection exists so customer messages reach your inbox and you can answer them.',
      'You may only send free-form replies within 24 hours of the customer\'s last message. After that WhatsApp requires an approved template, and a reply will be refused with that reason.',
      'Messages only arrive by webhook, so the callback above has to be reachable — there is no endpoint to poll for missed conversations.',
    ],
  },

  google_business: {
    platform: 'google_business',
    name: 'Google Business Profile',
    oauthSupported: true,
    manualSupported: true,
    steps: [
      {
        title: 'Open Google Cloud Console',
        description: 'Use the same project as YouTube, or create a new one',
        link: 'https://console.cloud.google.com/apis/library',
      },
      {
        title: 'Enable the APIs',
        description:
          'Enable "My Business Business Information API" and "Business Profile Performance API".',
      },
      {
        title: 'Request API access',
        description:
          'Google gates the Business Profile APIs behind an access request form; approval usually takes a few days.',
        link: 'https://developers.google.com/my-business/content/prereqs',
      },
      {
        title: 'Add the redirect URI',
        description:
          'On the OAuth client, add {API_URL}/api/v1/social-accounts/google_business/callback',
      },
    ],
    requiredFields: [
      {
        field: 'accessToken',
        label: 'Access Token',
        description: 'Google OAuth access token with the business.manage scope',
        required: true,
      },
    ],
    notes: [
      'The connected account is one verified location — connect each location separately.',
      'Posts expire from the profile after seven days unless they are an event or offer.',
      'Business Profile reports impressions rather than followers, so growth charts show views.',
    ],
  },
};