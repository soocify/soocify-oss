import axios from 'axios';
import { AiProviderService } from './ai-provider.service';
import { aspectFromSize } from './gemini.service';

jest.mock('axios');

function setup(settings: Record<string, string>) {
  const platform = { get: jest.fn(async (k: string) => settings[k] ?? null) };
  const config = { get: jest.fn(() => undefined) };
  const gemini = {
    resolveKey: jest.fn(async () => settings.GEMINI_API_KEY || ''),
    models: jest.fn(async () => ({ text: 'gemini-text', image: 'gemini-image' })),
    generateTexts: jest.fn(async (_s: string, _u: string, n: number) => ({
      texts: Array.from({ length: n }, () => 'hello'),
      model: 'gemini-text',
      usage: { promptTokens: 1, completionTokens: 4, totalTokens: 5 },
    })),
    generateImage: jest.fn(async () => ({ data: Buffer.from('png'), mimeType: 'image/png', model: 'gemini-image', usage: { promptTokens: null, completionTokens: null, totalTokens: null } })),
  };
  return { service: new AiProviderService(platform as any, config as any, gemini as any), gemini };
}

describe('AiProviderService provider choice', () => {
  it('uses Gemini when chosen, for text and images', async () => {
    const { service, gemini } = setup({ AI_PROVIDER: 'gemini', GEMINI_API_KEY: 'k' });
    expect(await service.providerName()).toBe('gemini');
    expect(await service.textModel()).toBe('gemini-text');

    const text = await service.generateText('sys', 'user', 2);
    // Both variants from one request: the prompt is paid for once.
    expect(gemini.generateTexts).toHaveBeenCalledTimes(1);
    expect(gemini.generateTexts).toHaveBeenCalledWith('sys', 'user', 2);
    expect(text.outputs).toEqual(['hello', 'hello']);
    expect(text.usage.totalTokens).toBe(5);

    const image = await service.generateImage('a cat', 1, '1792x1024');
    expect(gemini.generateImage).toHaveBeenCalledWith('a cat', '16:9');
    expect(image.outputs[0]).toMatch(/^data:image\/png;base64,/);
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('treats an API URL on Google as Gemini when no provider is set', async () => {
    const { service } = setup({ AI_API_URL: 'https://generativelanguage.googleapis.com/v1beta/openai/' });
    expect(await service.providerName()).toBe('gemini');
  });

  it('stays on the OpenAI API otherwise', async () => {
    const { service } = setup({ AI_API_KEY: 'sk' });
    expect(await service.providerName()).toBe('openai');
    expect(await service.textModel()).toBe('gpt-4o-mini');
  });

  it('sends chat to Google’s OpenAI-compatible endpoint with the Gemini key', async () => {
    (axios.post as jest.Mock).mockResolvedValueOnce({ data: { choices: [{ message: { role: 'assistant', content: 'hi' } }] } });
    const { service } = setup({ AI_PROVIDER: 'gemini', GEMINI_API_KEY: 'gk' });
    await service.chat([{ role: 'user', content: 'hi' }]);
    const [url, body, opts] = (axios.post as jest.Mock).mock.calls[0];
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
    expect(body.model).toBe('gemini-text');
    expect(opts.headers.Authorization).toBe('Bearer gk');
  });
});

describe('aspectFromSize', () => {
  it('maps pixel sizes to the nearest ratio', () => {
    expect(aspectFromSize('1024x1024')).toBe('1:1');
    expect(aspectFromSize('1024x1792')).toBe('9:16');
    expect(aspectFromSize('1536x1024')).toBe('3:2');
    expect(aspectFromSize(undefined)).toBe('1:1');
  });
});

describe('AiProviderService base URLs', () => {
  it('uses OpenAI itself when OpenAI is chosen, ignoring a leftover URL', async () => {
    (axios.post as jest.Mock).mockResolvedValueOnce({ data: { choices: [{ message: { content: 'hi' } }] } });
    const { service } = setup({ AI_PROVIDER: 'openai', AI_API_KEY: 'sk', AI_API_URL: 'https://generativelanguage.googleapis.com/v1beta/openai/' });
    await service.generateText('s', 'u', 1);
    expect((axios.post as jest.Mock).mock.calls.at(-1)[0]).toBe('https://api.openai.com/v1/chat/completions');
  });

  it('uses the custom URL when a custom provider is chosen', async () => {
    (axios.post as jest.Mock).mockResolvedValueOnce({ data: { choices: [{ message: { content: '{"a":1}' } }] } });
    const { service } = setup({ AI_PROVIDER: 'custom', AI_API_KEY: 'k', AI_API_URL: 'https://gateway.example.com/v1/' });
    const { value } = await service.generateJson<{ a: number }>('s', 'u');
    expect(value.a).toBe(1);
    const [url, body] = (axios.post as jest.Mock).mock.calls.at(-1);
    expect(url).toBe('https://gateway.example.com/v1/chat/completions');
    expect(body.response_format).toEqual({ type: 'json_object' });
  });
});
