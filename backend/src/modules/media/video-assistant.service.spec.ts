import axios from 'axios';
import { VideoAssistantService } from './video-assistant.service';

jest.mock('axios');
const mocked = axios as jest.Mocked<typeof axios>;

const service = (key = 'sk-test') =>
  new VideoAssistantService({ get: (k: string) => (k === 'OPENAI_API_KEY' ? key || undefined : undefined) } as any);

const answer = (content: unknown) =>
  mocked.post.mockResolvedValueOnce({ data: { choices: [{ message: { content: JSON.stringify(content) } }] } });

describe('VideoAssistantService.plan', () => {
  beforeEach(() => mocked.post.mockReset());

  it('keeps known actions, clamps their values and drops the rest', async () => {
    answer({
      reply: 'Cut the start and warmed it up.',
      actions: [
        { type: 'cut', from: 0, to: 2 },
        { type: 'colour', temperature: 5, brightness: 'x', contrast: 1.2 },
        { type: 'speed', speed: 40 },
        { type: 'rm -rf', path: '/' },
        { type: 'look', look: 'not-a-look' },
        { type: 'clean_audio', mode: 'something' },
        { type: 'text', text: '   ' },
        { type: 'cut', from: 3, to: 3 },
      ],
    });
    const out = await service().plan('cut the first 2 seconds and warm it', { selected: { kind: 'video' } });
    expect(out.reply).toBe('Cut the start and warmed it up.');
    expect(out.actions).toEqual([
      { type: 'cut', from: 0, to: 2 },
      { type: 'colour', temperature: 1, contrast: 1.2 },
      { type: 'speed', speed: 4 },
      { type: 'clean_audio', mode: 'denoise' },
    ]);
  });

  it('sends the request and editor state to the model', async () => {
    answer({ reply: 'Select a clip first.', actions: [] });
    const out = await service().plan('make it warmer', { selected: null });
    expect(out.actions).toEqual([]);
    const body = mocked.post.mock.calls[0][1] as any;
    expect(body.messages[1].content).toContain('make it warmer');
    expect(body.messages[1].content).toContain('"selected":null');
  });

  it('refuses an empty request and a server without a key', async () => {
    await expect(service().plan('  ', {})).rejects.toThrow('Tell the AI what to do.');
    await expect(service('').plan('warmer', {})).rejects.toThrow('OPENAI_API_KEY');
    expect(mocked.post).not.toHaveBeenCalled();
  });

  it('gives a colour look with every field clamped', async () => {
    answer({ brightness: 3, contrast: 1.1, name: 'Golden hour' });
    await expect(service().colourLook('warm golden hour')).resolves.toEqual({
      brightness: 0.5,
      contrast: 1.1,
      saturation: 1,
      temperature: 0,
      tint: 0,
      shadows: 0,
      highlights: 0,
      name: 'Golden hour',
    });
  });
});
