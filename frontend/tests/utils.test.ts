import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AGENCY_PLANS,
  COMPANY_PLANS,
  getNextPlan,
  getPlanLimits,
  isUnlimited,
} from '@/config/planLimits';
import {
  eeRoutes,
  eeSettingsGroups,
  eeSettingsPanels,
  eeSidebarSlots,
  getEeSlots,
  registerEeSlots,
} from '@/ee-slots';
import { appendMissingTags, describeContentCuts, moveItem } from '@/lib/platformFit';
import {
  canAddClient,
  canAddSocialAccount,
  canAddUser,
  canCreatePost,
  getPlanLimitsForDisplay,
  getUsagePercentage,
  isNearingLimit,
} from '@/utils/accessControl';
import {
  capitalize,
  formatCurrency,
  formatDuration,
  formatFileSize,
  formatNumber,
  formatPercentage,
  formatPhoneNumber,
  snakeToTitle,
  truncate,
} from '@/utils/formatters';
import { postTitle } from '@/utils/postTitle';
import { allTimezones, timezoneLabel, toZonedInput, wallTimeInZoneToUtc } from '@/utils/timezone';

describe('postTitle', () => {
  it('treats empty values and the "Untitled Post" placeholder as null', () => {
    assert.equal(postTitle('Untitled Post'), null);
    assert.equal(postTitle('  untitled post '), null);
    assert.equal(postTitle('UNTITLED POST'), null);
    assert.equal(postTitle(''), null);
    assert.equal(postTitle('   '), null);
    assert.equal(postTitle(null), null);
    assert.equal(postTitle(undefined), null);
  });

  it('trims and returns real post titles', () => {
    assert.equal(postTitle('  Product Launch  '), 'Product Launch');
    assert.equal(postTitle('Untitled Post 2'), 'Untitled Post 2');
  });
});

describe('formatters', () => {
  it('truncates long strings and preserves short ones', () => {
    assert.equal(truncate('Hello world', 5), 'Hello...');
    assert.equal(truncate('Hello world', 5, '…'), 'Hello…');
    assert.equal(truncate('Hello', 5), 'Hello');
    assert.equal(truncate('Hello', 10), 'Hello');
    assert.equal(truncate('', 5), '');
  });

  it('formats byte sizes into human-readable units', () => {
    assert.equal(formatFileSize(0), '0 Bytes');
    assert.equal(formatFileSize(512), '512 Bytes');
    assert.equal(formatFileSize(1024), '1 KB');
    assert.equal(formatFileSize(1536), '1.5 KB');
    assert.equal(formatFileSize(1024 * 1024), '1 MB');
    assert.equal(formatFileSize(1024 * 1024 * 2.5, 1), '2.5 MB');
    assert.equal(formatFileSize(1024 * 1024 * 1024), '1 GB');
  });

  it('formats casing and snake_case labels', () => {
    assert.equal(capitalize('hELLO'), 'Hello');
    assert.equal(capitalize('a'), 'A');
    assert.equal(capitalize(''), '');

    assert.equal(snakeToTitle('pending_approval'), 'Pending Approval');
    assert.equal(snakeToTitle('google_business'), 'Google Business');
    assert.equal(snakeToTitle(''), '');
  });

  it('formats phone numbers and durations', () => {
    assert.equal(formatPhoneNumber('5551234567'), '(555) 123-4567');
    assert.equal(formatPhoneNumber('1-555-123-4567'), '+1 (555) 123-4567');
    assert.equal(formatPhoneNumber('+44 20 7946 0958'), '+44 20 7946 0958');
    assert.equal(formatPhoneNumber(''), '');

    assert.equal(formatDuration(0), '0s');
    assert.equal(formatDuration(-10), '0s');
    assert.equal(formatDuration(45), '45s');
    assert.equal(formatDuration(90), '1m 30s');
    assert.equal(formatDuration(3600), '1h');
    assert.equal(formatDuration(8130), '2h 15m 30s');
  });

  it('formats currencies, numbers, and percentages', () => {
    assert.equal(formatCurrency(1234.5), '$1,234.50');
    assert.equal(formatCurrency(0), '$0.00');
    assert.equal(formatCurrency(99.9, 'EUR', 'en-US'), '€99.90');

    assert.equal(formatNumber(1234567), '1,234,567');
    assert.equal(formatNumber(0), '0');

    assert.equal(formatPercentage(0.15), '15%');
    assert.equal(formatPercentage(0.1234, 1), '12.3%');
    assert.equal(formatPercentage(0.1234, 2), '12.34%');
  });
});

describe('timezone utilities', () => {
  it('lists UTC and preserves any custom current timezone without duplicates', () => {
    const zones = allTimezones('Custom/Test_Zone');
    assert.ok(zones.includes('UTC'));
    assert.ok(zones.includes('Custom/Test_Zone'));
    assert.equal(new Set(zones).size, zones.length);
  });

  it('round-trips wall-clock times in UTC and Asia/Kathmandu', () => {
    const utcInstant = wallTimeInZoneToUtc('2026-06-15T14:30', 'UTC');
    assert.equal(utcInstant.toISOString(), '2026-06-15T14:30:00.000Z');
    assert.equal(toZonedInput(utcInstant, 'UTC'), '2026-06-15T14:30');

    // Asia/Kathmandu is UTC+5:45 with no DST
    const ktmInstant = wallTimeInZoneToUtc('2026-06-15T14:30', 'Asia/Kathmandu');
    assert.equal(ktmInstant.toISOString(), '2026-06-15T08:45:00.000Z');
    assert.equal(toZonedInput(ktmInstant, 'Asia/Kathmandu'), '2026-06-15T14:30');

    assert.equal(toZonedInput(null, 'UTC'), '');
  });

  it('formats readable timezone labels and falls back for unknown zones', () => {
    const ktmLabel = timezoneLabel('Asia/Kathmandu');
    assert.ok(ktmLabel.includes('Kathmandu'));
    assert.ok(ktmLabel.includes('Asia/Kathmandu'));
    assert.ok(ktmLabel.includes('+5:45'));

    const utcLabel = timezoneLabel('UTC');
    assert.ok(utcLabel.includes('UTC'));

    assert.equal(timezoneLabel('Invalid/Zone'), 'Invalid/Zone');
  });
});

describe('planLimits and accessControl', () => {
  it('resolves plan limits, unlimited flags, and upgrade progression', () => {
    assert.deepEqual(getPlanLimits('free'), COMPANY_PLANS.free);
    assert.deepEqual(getPlanLimits('Professional'), COMPANY_PLANS.professional);
    assert.deepEqual(getPlanLimits('unknown-tier'), COMPANY_PLANS.free);
    assert.deepEqual(getPlanLimits('Starter Agency', 'agency'), AGENCY_PLANS['starter-agency']);
    assert.deepEqual(getPlanLimits('unknown', 'agency'), AGENCY_PLANS['starter-agency']);

    assert.equal(isUnlimited(-1), true);
    assert.equal(isUnlimited(0), false);
    assert.equal(isUnlimited(25), false);

    assert.equal(getNextPlan('free'), 'starter');
    assert.equal(getNextPlan('starter'), 'professional');
    assert.equal(getNextPlan('enterprise'), null);
    assert.equal(getNextPlan('unrecognised'), 'starter');
    assert.equal(getNextPlan('starter-agency', 'agency'), 'professional-agency');
    assert.equal(getNextPlan('enterprise-agency', 'agency'), null);
  });

  it('checks social account, client, post, and user limits', () => {
    const free = COMPANY_PLANS.free;
    const starter = COMPANY_PLANS.starter;
    const enterprise = COMPANY_PLANS.enterprise;
    const starterAgency = AGENCY_PLANS['starter-agency'];
    const enterpriseAgency = AGENCY_PLANS['enterprise-agency'];

    assert.deepEqual(canAddSocialAccount(1, free), {
      allowed: true,
      reason: undefined,
      currentUsage: 1,
      limit: 2,
      isAtLimit: false,
      upgradeRequired: false,
    });
    const blockedAccount = canAddSocialAccount(2, free);
    assert.equal(blockedAccount.allowed, false);
    assert.equal(blockedAccount.isAtLimit, true);
    assert.equal(blockedAccount.upgradeRequired, true);
    assert.match(blockedAccount.reason ?? '', /2 social accounts/);
    assert.equal(canAddSocialAccount(100, enterprise).allowed, true);
    assert.equal(canAddSocialAccount(100, enterprise).limit, -1);

    assert.equal(canAddClient(4, starterAgency).allowed, true);
    assert.equal(canAddClient(5, starterAgency).allowed, false);
    assert.equal(canAddClient(0, free).allowed, false);
    assert.equal(canAddClient(200, enterpriseAgency).allowed, true);

    assert.equal(canCreatePost(9, free).allowed, true);
    assert.equal(canCreatePost(10, free).allowed, false);
    assert.equal(canCreatePost(500, COMPANY_PLANS.professional).allowed, true);

    assert.equal(canAddUser(2, starter).allowed, true);
    assert.equal(canAddUser(3, starter).allowed, false);
    assert.equal(canAddUser(50, enterprise).allowed, true);
  });

  it('computes usage percentages, nearing-limit thresholds, and display summaries', () => {
    assert.equal(getUsagePercentage(5, 10), 50);
    assert.equal(getUsagePercentage(15, 10), 100);
    assert.equal(getUsagePercentage(50, -1), 0);

    assert.equal(isNearingLimit(7, 10), false);
    assert.equal(isNearingLimit(8, 10), true);
    assert.equal(isNearingLimit(10, 10), true);
    assert.equal(isNearingLimit(999, -1), false);

    assert.deepEqual(getPlanLimitsForDisplay(COMPANY_PLANS.free), {
      socialAccounts: 2,
      posts: '10/month',
      users: 1,
      clients: 'N/A',
    });
    assert.deepEqual(getPlanLimitsForDisplay(COMPANY_PLANS.enterprise), {
      socialAccounts: 'Unlimited',
      posts: 'Unlimited',
      users: 'Unlimited',
      clients: 'N/A',
    });
    assert.deepEqual(getPlanLimitsForDisplay(AGENCY_PLANS['starter-agency']), {
      socialAccounts: 10,
      posts: '500/month',
      users: 5,
      clients: 5,
    });
    assert.deepEqual(getPlanLimitsForDisplay(AGENCY_PLANS['enterprise-agency']), {
      socialAccounts: 'Unlimited',
      posts: 'Unlimited',
      users: 'Unlimited',
      clients: 'Unlimited',
    });
  });
});

describe('platformFit', () => {
  it('describes media overflow, hashtag limits, caption truncation, and video duration cuts', () => {
    const singleOverflow = describeContentCuts(
      [{ platform: 'twitter', accountName: '@soocify', caption: 'Short post' }],
      5,
    );
    assert.equal(singleOverflow.length, 1);
    assert.match(singleOverflow[0], /Twitter\/X \(@soocify\): takes 4 — file 5 won't be published\./);

    const multiOverflow = describeContentCuts([{ platform: 'twitter', caption: 'Short' }], 6);
    assert.match(multiOverflow[0], /files 5–6 won't be published/);

    const igTags = describeContentCuts(
      [{ platform: 'instagram', caption: 'Hi #one #two #three #four #five #six #seven' }],
      1,
    );
    assert.equal(igTags.length, 1);
    assert.match(igTags[0], /Instagram: allows 5 hashtags — #six #seven will be removed\./);

    const tiktokTags = describeContentCuts(
      [{ platform: 'tiktok', caption: '#a #b #c #d #e #f' }],
      1,
    );
    assert.equal(tiktokTags.length, 1);
    assert.match(tiktokTags[0], /TikTok: allows 5 hashtags — #f will be removed\./);

    assert.deepEqual(
      describeContentCuts([{ platform: 'instagram', caption: '#a #b #c #d #e' }], 1),
      [],
    );

    const longCaption = describeContentCuts(
      [{ platform: 'twitter', caption: 'a'.repeat(300) }],
      0,
    );
    assert.equal(longCaption.length, 1);
    assert.match(longCaption[0], /caption is 300 characters, limit 280/);

    const longVideo = describeContentCuts(
      [{ platform: 'twitter', caption: 'Clip' }],
      1,
      200,
    );
    assert.equal(longVideo.length, 1);
    assert.match(longVideo[0], /video is 200s, limit 140s/);

    // Discord has no video duration cap and unknown platforms are ignored
    assert.deepEqual(
      describeContentCuts(
        [
          { platform: 'discord', caption: 'Long stream highlight' },
          { platform: 'unknown-platform', caption: 'x'.repeat(5000) },
        ],
        1,
        10_000,
      ),
      [],
    );
  });

  it('deduplicates and appends only missing hashtags', () => {
    assert.equal(
      appendMissingTags('Hello #Launch', ['#launch', '#Soocify', '#Soocify', '#']),
      'Hello #Launch\n\n#Soocify',
    );
    assert.equal(appendMissingTags('', ['#one', '#two', '#one']), '#one #two');
    assert.equal(appendMissingTags('Already has #news', ['#news']), 'Already has #news');
  });

  it('moves list items immutably and handles out-of-bounds indices', () => {
    const original = ['a', 'b', 'c', 'd'];
    const moved = moveItem(original, 0, 2);
    assert.deepEqual(moved, ['b', 'c', 'a', 'd']);
    assert.deepEqual(original, ['a', 'b', 'c', 'd']);

    assert.equal(moveItem(original, 1, 1), original);
    assert.equal(moveItem(original, -1, 2), original);
    assert.equal(moveItem(original, 0, 99), original);
  });
});

describe('ee-slots', () => {
  it('starts empty in OSS builds and reflects registered extension slots cleanly', () => {
    const slots = getEeSlots();
    assert.equal(slots.routes.length, 0);
    assert.equal(slots.sidebar.length, 0);
    assert.equal(slots.settingsGroups.length, 0);
    assert.equal(slots.settingsPanels.length, 0);

    const DummyPage = () => null;
    try {
      registerEeSlots({
        routes: [{ path: '/sample-addon', title: 'Sample Add-on', component: DummyPage }],
        sidebar: [
          {
            section: 'manage',
            items: [{ text: 'Sample Add-on', path: '/sample-addon', icon: null }],
          },
        ],
        settingsGroups: [
          {
            heading: 'Extensions',
            items: [{ key: 'sample-addon', label: 'Sample Add-on' }],
          },
        ],
        settingsPanels: [{ key: 'sample-addon', render: () => null }],
      });

      assert.equal(eeRoutes.length, 1);
      assert.equal(eeRoutes[0].path, '/sample-addon');
      assert.equal(eeSidebarSlots.length, 1);
      assert.equal(eeSidebarSlots[0].section, 'manage');
      assert.equal(eeSettingsGroups.length, 1);
      assert.equal(eeSettingsGroups[0].heading, 'Extensions');
      assert.equal(eeSettingsPanels.length, 1);
      assert.equal(eeSettingsPanels[0].key, 'sample-addon');
    } finally {
      slots.routes.length = 0;
      slots.sidebar.length = 0;
      slots.settingsGroups.length = 0;
      slots.settingsPanels.length = 0;
    }

    assert.equal(eeRoutes.length, 0);
    assert.equal(eeSidebarSlots.length, 0);
    assert.equal(eeSettingsGroups.length, 0);
    assert.equal(eeSettingsPanels.length, 0);
  });
});
