import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getMetaMaskEthereumProvider,
  waitForMetaMaskProvider,
  resetEip6963ProvidersForTest,
  getMetaMaskDeepLinkUrl,
} from '../../dashboard/lib/hedera/chain.ts';

test('MetaMask EIP-6963, multi-provider filtering, async wait & deep-link helper', async (t) => {
  await t.test('filters Brave/Phantom/Coinbase out of window.ethereum.providers', () => {
    const braveProvider = { isMetaMask: true, isBraveWallet: true, id: 'brave' };
    const phantomProvider = { isPhantom: true, id: 'phantom' };
    const realMetaMask = { isMetaMask: true, id: 'metamask' };

    const picked = getMetaMaskEthereumProvider({
      providers: [braveProvider, phantomProvider, realMetaMask],
    });

    assert.equal(picked, realMetaMask);
  });

  await t.test('prefers EIP-6963 io.metamask even when another wallet overwrote window.ethereum', async () => {
    const prevWindow = (globalThis as any).window;
    const prevEvent = (globalThis as any).Event;
    const pendingTimers: ReturnType<typeof setTimeout>[] = [];
    try {
      resetEip6963ProvidersForTest();
      const listeners = new Map<string, Set<(e: any) => void>>();
      const hijackedWindowEth = { isPhantom: true, id: 'phantom-hijack' };
      const realMetaMask = { isMetaMask: true, id: 'metamask-6963' };

      (globalThis as any).Event = class SimpleEvent {
        type: string;
        constructor(type: string) {
          this.type = type;
        }
      };

      (globalThis as any).window = {
        ethereum: hijackedWindowEth,
        addEventListener(type: string, fn: (e: any) => void) {
          if (!listeners.has(type)) listeners.set(type, new Set());
          listeners.get(type)!.add(fn);
        },
        removeEventListener(type: string, fn: (e: any) => void) {
          listeners.get(type)?.delete(fn);
        },
        dispatchEvent(evt: { type: string }) {
          if (evt.type === 'eip6963:requestProvider') {
            pendingTimers.push(
              setTimeout(() => {
                const fns = listeners.get('eip6963:announceProvider');
                if (fns) {
                  for (const fn of fns) {
                    fn({
                      detail: {
                        info: { rdns: 'io.metamask', name: 'MetaMask', uuid: 'mm-uuid-1' },
                        provider: realMetaMask,
                      },
                    });
                  }
                }
              }, 15)
            );
          }
          return true;
        },
      };

      const resolved = await waitForMetaMaskProvider(300);
      assert.equal(resolved, realMetaMask);
    } finally {
      for (const timer of pendingTimers) clearTimeout(timer);
      resetEip6963ProvidersForTest();
      if (prevWindow === undefined) delete (globalThis as any).window;
      else (globalThis as any).window = prevWindow;
      if (prevEvent === undefined) delete (globalThis as any).Event;
      else (globalThis as any).Event = prevEvent;
    }
  });

  await t.test('waits for late ethereum#initialized injection', async () => {
    const prevWindow = (globalThis as any).window;
    const prevEvent = (globalThis as any).Event;
    try {
      resetEip6963ProvidersForTest();
      const listeners = new Map<string, Set<(e: any) => void>>();
      const lateMetaMask = { isMetaMask: true, id: 'metamask-late' };
      const win: any = {
        ethereum: null,
        addEventListener(type: string, fn: (e: any) => void) {
          if (!listeners.has(type)) listeners.set(type, new Set());
          listeners.get(type)!.add(fn);
        },
        removeEventListener(type: string, fn: (e: any) => void) {
          listeners.get(type)?.delete(fn);
        },
        dispatchEvent() {
          return true;
        },
      };
      (globalThis as any).window = win;

      setTimeout(() => {
        win.ethereum = lateMetaMask;
        for (const fn of listeners.get('ethereum#initialized') ?? []) {
          fn({});
        }
      }, 20);

      const resolved = await waitForMetaMaskProvider(300);
      assert.equal(resolved, lateMetaMask);
    } finally {
      resetEip6963ProvidersForTest();
      if (prevWindow === undefined) delete (globalThis as any).window;
      else (globalThis as any).window = prevWindow;
      if (prevEvent === undefined) delete (globalThis as any).Event;
      else (globalThis as any).Event = prevEvent;
    }
  });

  await t.test('builds valid MetaMask Mobile universal dapp deep link', () => {
    assert.equal(
      getMetaMaskDeepLinkUrl('https://console.paidx.cc/onboarding?step=2'),
      'https://metamask.app.link/dapp/console.paidx.cc/onboarding?step=2'
    );
  });
});
