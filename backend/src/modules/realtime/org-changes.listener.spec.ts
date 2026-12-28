import { OrgChangesListener } from './org-changes.listener';

describe('OrgChangesListener pacing', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const setup = () => {
    const gateway = { emitOrgChanged: jest.fn(), emitPlatformChanged: jest.fn() };
    const listener = new OrgChangesListener({} as any, gateway as any);
    const notify = (resources: string) =>
      (listener as any).onNotification(JSON.stringify({ org: 'org-1', resources }));
    return { gateway, notify };
  };

  it('pushes a burst once, shortly after it starts', () => {
    const { gateway, notify } = setup();
    notify('storage');
    notify('storage');
    notify('social-accounts');
    jest.advanceTimersByTime(750);
    expect(gateway.emitOrgChanged).toHaveBeenCalledTimes(1);
    expect(gateway.emitOrgChanged).toHaveBeenCalledWith('org-1', ['storage', 'social-accounts']);
  });

  it('pushes to one organization at most once every 5 seconds during a long sync', () => {
    const { gateway, notify } = setup();
    // A sync writing a row every 100 ms for 20 seconds.
    for (let t = 0; t < 20_000; t += 100) {
      notify('storage');
      jest.advanceTimersByTime(100);
    }
    jest.advanceTimersByTime(5_000);
    // Was ~27 pushes (one per 750 ms); now about one per 5 s.
    expect(gateway.emitOrgChanged.mock.calls.length).toBeGreaterThanOrEqual(4);
    expect(gateway.emitOrgChanged.mock.calls.length).toBeLessThanOrEqual(6);
  });
});
