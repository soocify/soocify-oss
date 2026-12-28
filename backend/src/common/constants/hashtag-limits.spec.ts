import {
  countInlineHashtags,
  fitHashtagsToPlatform,
  hashtagLimitFor,
  limitInlineHashtags,
} from './hashtag-limits';

describe('hashtag limits', () => {
  it('takes the tightest cap among the target platforms', () => {
    expect(hashtagLimitFor(['linkedin'])).toBe(10);
    expect(hashtagLimitFor(['linkedin', 'instagram'])).toBe(5);
    expect(hashtagLimitFor(['tiktok'])).toBe(5);
    expect(hashtagLimitFor([])).toBe(10);
  });

  it('keeps the first N inline hashtags and drops the rest', () => {
    const text = 'Big news today!\n\n#one #two #three #four #five #six #seven';
    const out = limitInlineHashtags(text, 5);
    expect(out).toBe('Big news today!\n\n#one #two #three #four #five');
    expect(countInlineHashtags(out)).toBe(5);
  });

  it('removes all of them at 0 and leaves text without hashtags alone', () => {
    expect(limitInlineHashtags('Hi #a #b', 0)).toBe('Hi');
    expect(limitInlineHashtags('No tags here, #1 fan', 5)).toBe('No tags here, #1 fan');
  });

  it('does not count URL fragments or mid-word # as hashtags', () => {
    expect(countInlineHashtags('see https://x.com/page#top and C#')).toBe(0);
  });
});

describe('fitHashtagsToPlatform', () => {
  const caption = 'Launch day #a #b\n\n#c #d #e #f #g';

  it('trims to five on Instagram and TikTok, keeping inline ones first', () => {
    expect(fitHashtagsToPlatform('instagram', caption)).toBe('Launch day #a #b\n\n#c #d #e');
    expect(fitHashtagsToPlatform('tiktok', caption)).toBe('Launch day #a #b\n\n#c #d #e');
  });

  it('leaves other platforms and captions within the cap untouched', () => {
    expect(fitHashtagsToPlatform('linkedin', caption)).toBe(caption);
    expect(fitHashtagsToPlatform('instagram', 'Hi #a #b')).toBe('Hi #a #b');
  });
});
