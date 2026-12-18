import { describe, it, expect } from 'vitest'
import { rememberAccounts, selectAccount } from '../src/accounts.js'

describe('saved service accounts', () => {
  it('migrates existing credentials and keeps bookkeeping when switching away and back', () => {
    const first = rememberAccounts({ ygToken: 'first', ygCompanyId: 'a', ygTaskMap: { n: 'task-a' }, salt: 'profile-salt' })
    const firstId = first.serviceAccounts.yougile.activeId
    let second = selectAccount(first, 'yougile', null)
    expect(second.ygTaskMap).toBeUndefined()
    second = rememberAccounts({ ...second, ygToken: 'second', ygCompanyId: 'b', ygTaskMap: { n: 'task-b' } }, first)
    const secondId = second.serviceAccounts.yougile.activeId
    const restored = rememberAccounts(selectAccount(second, 'yougile', firstId), second)
    expect(restored.ygToken).toBe('first')
    expect(restored.ygTaskMap).toEqual({ n: 'task-a' })
    expect(restored.salt).toBe('profile-salt')
    const back = rememberAccounts(selectAccount(restored, 'yougile', secondId), restored)
    expect(back.ygToken).toBe('second')
    expect(back.ygTaskMap).toEqual({ n: 'task-b' })
  })
  it('isolates services and preserves credentials on disconnect', () => {
    const initial = rememberAccounts({ ydToken: 'yandex', sshSync: { transport: 'http', url: 'https://server', token: 'secret' }, sshHashMap: { n: 'hash' } })
    const serverId = initial.serviceAccounts.server.activeId
    const disconnected = selectAccount(initial, 'server', null)
    expect(disconnected.ydToken).toBe('yandex')
    expect(disconnected.sshSync).toBeUndefined()
    expect(disconnected.sshHashMap).toBeUndefined()
    expect(selectAccount(disconnected, 'server', serverId).sshHashMap).toEqual({ n: 'hash' })
  })
  it('updates bookkeeping without duplicating an account', () => {
    const initial = rememberAccounts({ ygToken: 'token', ygCompanyId: 'company' })
    const updated = rememberAccounts({ ...initial, ygHashMap: { n: 'latest' } }, initial)
    expect(updated.serviceAccounts.yougile.items).toHaveLength(1)
    expect(updated.serviceAccounts.yougile.items[0].settings.ygHashMap).toEqual({ n: 'latest' })
  })
})
