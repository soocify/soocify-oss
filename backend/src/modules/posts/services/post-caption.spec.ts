import { appendLink, appendTags } from './post-publisher.service';

describe('caption helpers', () => {
  it('appends hashtags and mentions not already typed', () => {
    expect(appendTags('Sale #sale', ['Sale', 'summer'], ['@bob'])).toBe('Sale #sale\n\n#summer @bob');
  });

  it('appends the link unless native or already present', () => {
    expect(appendLink('Hi', 'https://x.co')).toBe('Hi\n\nhttps://x.co');
    expect(appendLink('Hi', 'https://x.co', true)).toBe('Hi');
    expect(appendLink('Hi https://x.co', 'https://x.co')).toBe('Hi https://x.co');
    expect(appendLink('Hi', null)).toBe('Hi');
  });
});
