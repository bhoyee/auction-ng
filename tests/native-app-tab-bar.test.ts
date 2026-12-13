import { expect, it } from 'vitest';
import { appTabTargets } from '../apps/mobile/lib/tab-bar-layout';

it('sends each tab to its own screen from any page', () => {
  expect(appTabTargets(true).map((tab) => [tab.title, tab.href])).toEqual([
    ['Home', '/'],
    ['Browse', '/browse'],
    ['Watchlist', '/watchlist'],
    ['Account', '/login'],
    ['More', null],
  ]);
});

it('sends signed-out buyers to sign in from the Account tab', () => {
  expect(appTabTargets(false)[3]).toEqual({
    name: 'login',
    title: 'Sign in',
    href: '/sign-in',
  });
});
