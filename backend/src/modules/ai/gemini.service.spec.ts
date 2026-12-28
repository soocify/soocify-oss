import axios from 'axios';
import { GeminiService } from './gemini.service';

jest.mock('axios');
const post = axios.post as jest.Mock;

function service(model = 'gemini-2.5-flash') {
  const settings = {
    getString: jest.fn(async (key: string, fallback?: string) => {
      if (key === 'GEMINI_API_KEY' || key.toLowerCase().includes('gemini_api_key')) return 'k';
      if (key.toLowerCase().includes('text_model')) return model;
      return fallback ?? '';
    }),
  };
  return new GeminiService(settings as any);
}

const reply = (texts: string[]) => ({
  data: {
    candidates: texts.map((t) => ({ content: { parts: [{ text: t }] } })),
    usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10 * texts.length, totalTokenCount: 100 + 10 * texts.length },
  },
});

const badRequest = (message: string) =>
  Object.assign(new Error('400'), { response: { status: 400, data: { error: { message } } } });

describe('GeminiService token savings', () => {
  beforeEach(() => post.mockReset());

  it('asks for every variant in one request, with low thinking and an output cap', async () => {
    post.mockResolvedValueOnce(reply(['a', 'b', 'c']));
    const res = await service().generateTexts('sys', 'user', 3);

    expect(post).toHaveBeenCalledTimes(1);
    const config = post.mock.calls[0][1].generationConfig;
    expect(config.candidateCount).toBe(3);
    expect(config.thinkingConfig).toEqual({ thinkingBudget: 0 });
    expect(config.maxOutputTokens).toBeGreaterThan(0);
    expect(res.texts).toEqual(['a', 'b', 'c']);
    expect(res.usage.promptTokens).toBe(100);
  });

  it('drops a refused setting, retries, and does not send it to that model again', async () => {
    post
      .mockRejectedValueOnce(badRequest('candidateCount > 1 is not supported for this model'))
      .mockResolvedValueOnce(reply(['a']))
      .mockResolvedValueOnce(reply(['b']))
      .mockResolvedValueOnce(reply(['c']))
      .mockResolvedValueOnce(reply(['d']));
    const svc = service();
    const res = await svc.generateTexts('sys', 'user', 2);

    expect(res.texts).toEqual(['a', 'b']);
    const retried = post.mock.calls[1][1].generationConfig;
    expect(retried.candidateCount).toBeUndefined();
    // Thinking was not what the error named, so it is still sent.
    expect(retried.thinkingConfig).toEqual({ thinkingBudget: 0 });

    await svc.generateTexts('sys', 'user', 2);
    expect(post.mock.calls[3][1].generationConfig.candidateCount).toBeUndefined();
  });

  it('reads images at low resolution, but leaves long-form JSON thinking alone', async () => {
    post.mockResolvedValue(reply(['{"ok":true}']));
    const svc = service('gemini-3-flash');

    await svc.generateMultimodalJson('sys', 'user', [{ mimeType: 'image/jpeg', dataBase64: 'AAAA' }]);
    const compose = post.mock.calls[0][1].generationConfig;
    expect(compose.mediaResolution).toBe('MEDIA_RESOLUTION_LOW');
    expect(compose.thinkingConfig).toEqual({ thinkingLevel: 'low' });

    await svc.generateJson('sys', 'user');
    const blog = post.mock.calls[1][1].generationConfig;
    expect(blog.thinkingConfig).toBeUndefined();
    expect(blog.mediaResolution).toBeUndefined();
  });
});
