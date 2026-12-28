import { escapeLittleText } from './linkedin.adapter';

describe('escapeLittleText', () => {
  it('escapes LinkedIn markup characters', () => {
    expect(escapeLittleText('Proud (really) @here *wow* [x] <y> ~z | {a}')).toBe(
      'Proud \\(really\\) \\@here \\*wow\\* \\[x\\] \\<y\\> \\~z \\| \\{a\\}',
    );
  });

  it('keeps hashtags clickable, underscores included', () => {
    expect(escapeLittleText('Join us #Soocify #work_life')).toBe(
      'Join us {hashtag|\\#|Soocify} {hashtag|\\#|work_life}',
    );
  });

  it('escapes a lone hash and a backslash', () => {
    expect(escapeLittleText('# 1 \\ 2')).toBe('\\# 1 \\\\ 2');
  });
});
