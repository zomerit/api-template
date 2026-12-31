import { describe, expect, it } from 'vitest'
import type { Claim } from '../types'
import { fullName, namesFromClaim, NO_NAME, placeholderName, splitFullName } from './person-name'

const claim = (claims: Record<string, unknown>) => ({ email: 'sara@acme.com', ...claims }) as unknown as Claim

describe('splitFullName', () => {
  it.each([
    ['Sara Lindqvist', 'Sara', 'Lindqvist'],
    ['Jan van der Berg', 'Jan', 'van der Berg'],
    ['  Ada \t  Lovelace ', 'Ada', 'Lovelace'],
    ['Madonna', 'Madonna', undefined],
    ['李 小龙', '李', '小龙'],
  ])('splits %j at the first space', (name, firstName, lastName) => {
    expect(splitFullName(name)).toEqual({ firstName, lastName })
  })

  it('gives nothing for nothing, or for something that is not text', () => {
    for (const none of ['', '   ', null, undefined, 42, { formatted: 'Sara' }]) expect(splitFullName(none)).toEqual({})
  })

  it('keeps each part within the api’s 100 characters', () => {
    const { firstName, lastName } = splitFullName(`${'a'.repeat(300)} ${'b '.repeat(300)}`)
    expect(firstName).toHaveLength(100)
    expect(lastName!.length).toBeLessThanOrEqual(100)
    expect(lastName).toBe(lastName!.trim())
  })
})

describe('namesFromClaim', () => {
  it('takes the parts when the provider has them, the app’s own claims first', () => {
    const jan = claim({ given_name: 'Jan Willem', family_name: 'de Vries', name: 'J.W. de Vries' })
    expect(namesFromClaim(jan)).toEqual({ firstName: 'Jan Willem', lastName: 'de Vries' })
    expect(namesFromClaim(claim({ first_name: 'Sam', given_name: 'Samuel', family_name: 'Ito' }))).toEqual({
      firstName: 'Sam',
      lastName: 'Ito',
    })
    expect(namesFromClaim(claim({ first_name: ' ', given_name: 'Samuel' }))).toEqual({ firstName: 'Samuel' })
  })

  it('keeps half a name rather than guessing the other half', () => {
    expect(namesFromClaim(claim({ given_name: 'Sara', name: 'Sara Lindqvist' }))).toEqual({ firstName: 'Sara' })
    expect(namesFromClaim(claim({ family_name: 'Ito' }))).toEqual({ lastName: 'Ito' })
  })

  it('splits the one name our sign-up page asks for', () => {
    expect(namesFromClaim(claim({ name: 'Sara Lindqvist' }))).toEqual({ firstName: 'Sara', lastName: 'Lindqvist' })
  })

  // Apple's `name` is mapped to the address, and a pool that requires a name gets the part before the @.
  it('does not take an email address, or the part before its @, for a name', () => {
    expect(namesFromClaim(claim({ name: 'sara@acme.com' }))).toEqual({})
    expect(namesFromClaim(claim({ name: 'x7k@privaterelay.appleid.com', email: 'sara@acme.com' }))).toEqual({})
    expect(namesFromClaim(claim({ name: placeholderName('sara@acme.com') }))).toEqual({})
    expect(namesFromClaim(claim({ name: 'Finance', email: 'Finance@acme.com' }))).toEqual({})
    expect(namesFromClaim(claim({ name: 'finance', email: 'Finance@acme.com' }))).toEqual({})
  })

  // A pool that requires both names holds a space for a missing one; a person types a dash.
  it('does not take a stand-in for a first or last name', () => {
    for (const none of [NO_NAME, '-', ' . ']) {
      expect(namesFromClaim(claim({ given_name: 'Sara', family_name: none }))).toEqual({ firstName: 'Sara' })
      expect(namesFromClaim(claim({ given_name: none, family_name: none }))).toEqual({})
    }
    expect(namesFromClaim(claim({ given_name: NO_NAME, family_name: NO_NAME, name: 'Ada Lovelace' }))).toEqual({
      firstName: 'Ada',
      lastName: 'Lovelace',
    })
  })

  it('knows a name from the address it resembles', () => {
    expect(namesFromClaim(claim({ name: 'Sara' }))).toEqual({ firstName: 'Sara' })
  })

  it('gives nothing when the token has only an address', () => {
    expect(namesFromClaim(claim({}))).toEqual({})
    expect(namesFromClaim(claim({ name: '', given_name: '', family_name: null }))).toEqual({})
  })
})

describe('fullName', () => {
  it('joins what there is', () => {
    expect(fullName({ firstName: ' Jan ', lastName: 'van der Berg' })).toBe('Jan van der Berg')
    expect(fullName({ firstName: 'Jan', lastName: null })).toBe('Jan')
    expect(fullName({ firstName: ' ', lastName: undefined })).toBe('')
  })
})
