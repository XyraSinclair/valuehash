import { isoEqual } from 'isoequal'
import { describe, expect, it } from 'vitest'
import { createValueKey, UNORDERED, valueHash, valueKey } from './index.js'
import { prng, randomOrderedCycle, randomTree, shuffledClone } from './testKit.js'

describe('canonical primitive encoding', () => {
    it('distinguishes every primitive type and SameValue number case', () => {
        const values = ['123', 123, 123n, [123], true, false, null, undefined, 0, -0, NaN, Infinity, -Infinity]
        expect(new Set(values.map(valueKey))).toHaveLength(values.length)
        expect(valueKey(NaN)).toBe(valueKey(Number.NaN))
    })

    it('cannot be forged with delimiters, backslashes, or lone surrogates', () => {
        const strings = ['x', '\u001dn1:0', '\\u001d', '\ud800', 'x\u001ds1:y']
        expect(new Set(strings.map(valueKey))).toHaveLength(strings.length)
        for (const string of strings) {
            const key = valueKey(string)
            expect(JSON.parse(JSON.stringify(key))).toBe(key)
            expect(key).not.toMatch(/[\ud800-\udfff]/u)
        }
    })
})

describe('ordered structures', () => {
    it('sorts object keys and preserves the plain-object prototype class', () => {
        expect(valueKey({ a: 1, b: 2 })).toBe(valueKey({ b: 2, a: 1 }))
        expect(valueKey(Object.assign(Object.create(null), { a: 1 }))).not.toBe(valueKey({ a: 1 }))
    })

    it('distinguishes arrays, objects, sparse holes, and undefined', () => {
        expect(valueKey([1, 2, 3])).not.toBe(valueKey({ 0: 1, 1: 2, 2: 3 }))
        expect(valueKey(new Array(1))).not.toBe(valueKey([undefined]))
        expect(valueKey([])).not.toBe(valueKey(new Array(1)))
    })

    it('supports ordered cycles with relative back-references', () => {
        const a: Record<string, unknown> = { name: 'a' }
        a.self = a
        const b: Record<string, unknown> = { self: null, name: 'a' }
        b.self = b
        expect(valueKey(a)).toBe(valueKey(b))

        const two: Record<string, unknown> = { name: 'a' }
        two.self = { name: 'a', self: two }
        expect(valueKey(two)).not.toBe(valueKey(a))
    })

    it('uses unfolding semantics for acyclic sharing', () => {
        const shared = {}
        expect(valueKey([shared, shared])).toBe(valueKey([{}, {}]))
        expect(isoEqual([shared, shared], [{}, {}])).toBe(false)
    })
})

describe('built-in structures', () => {
    it('canonicalizes Set and Map insertion order', () => {
        expect(valueKey(new Set([{ x: 1 }, 2]))).toBe(valueKey(new Set([2, { x: 1 }])))
        expect(valueKey(new Map<unknown, unknown>([[{ x: 1 }, 'a'], [2, 'b']]))).toBe(
            valueKey(new Map<unknown, unknown>([[2, 'b'], [{ x: 1 }, 'a']]))
        )
        expect(valueKey(new Map([[1, '2']]))).not.toBe(valueKey(new Map([['1', 2]])))
    })

    it('counts structural multiplicity in sets', () => {
        expect(valueKey(new Set([{}, {}]))).not.toBe(valueKey(new Set([{}])))
    })

    it('supports cycles contained wholly within unordered members', () => {
        const a: Record<string, unknown> = {}
        a.self = a
        const b: Record<string, unknown> = {}
        b.self = b
        expect(valueKey(new Set([a, 1]))).toBe(valueKey(new Set([1, b])))
    })

    it('rejects cycles crossing an unordered boundary', () => {
        const direct = new Set<unknown>()
        direct.add(direct)
        expect(() => valueKey(direct)).toThrow(/cycles through unordered collections/)

        const indirect = new Map<unknown, unknown>()
        indirect.set('self', { indirect })
        expect(() => valueKey(indirect)).toThrow(/cycles through unordered collections/)
    })

    it('encodes Date, RegExp, ArrayBuffer, TypedArray, and boxed primitives', () => {
        expect(valueKey(new Date(123))).not.toBe(valueKey(new Date(124)))
        expect(valueKey(/a/gi)).toBe(valueKey(new RegExp('a', 'ig')))
        expect(valueKey(/a/g)).not.toBe(valueKey(/a/i))
        expect(valueKey(new Uint8Array([1, 2]).buffer)).toBe(valueKey(new Uint8Array([1, 2]).buffer))
        expect(valueKey(new Uint8Array([1, 2]))).not.toBe(valueKey(new Int8Array([1, 2])))
        const nanA = new Float64Array(1)
        const nanB = new Float64Array(1)
        new DataView(nanA.buffer).setBigUint64(0, 0x7ff8_0000_0000_0001n, true)
        new DataView(nanB.buffer).setBigUint64(0, 0x7ff8_0000_0000_0002n, true)
        expect(valueKey(nanA)).toBe(valueKey(nanB))
        expect(valueKey(nanA.buffer)).not.toBe(valueKey(nanB.buffer))
        expect(valueKey(Object(1))).toBe(valueKey(new Number(1)))
        expect(valueKey(Object(1))).not.toBe(valueKey(1))
        expect(valueKey(Object(1n))).not.toBe(valueKey(Object(1)))
    })
})

describe('unordered-collection protocol', () => {
    class Bag<T> implements Iterable<T> {
        readonly [UNORDERED] = true
        constructor(private readonly items: T[]) {}
        *[Symbol.iterator]() {
            yield* this.items
        }
    }

    it('treats declared iterables as multisets', () => {
        expect(valueKey(new Bag([1, 1, 2]))).toBe(valueKey(new Bag([2, 1, 1])))
        expect(valueKey(new Bag([1, 1, 2]))).not.toBe(valueKey(new Bag([1, 2, 2])))
    })

    it('supports an instance detector', () => {
        class ForeignBag<T> {
            constructor(readonly items: T[]) {}
            *[Symbol.iterator]() {
                yield* this.items
            }
        }
        const key = createValueKey({ isUnorderedCollection: (value) => value instanceof ForeignBag })
        expect(key(new ForeignBag([1, 2]))).toBe(key(new ForeignBag([2, 1])))
        expect(() => valueKey(new ForeignBag([1, 2]))).toThrow(/class instance/)
    })

    it('requires declared collections to be iterable', () => {
        expect(() => valueKey({ [UNORDERED]: true })).toThrow(/must be iterable/)
    })
})

describe('unsupported values and lossy hashing', () => {
    it.each([
        ['function', () => valueKey(() => 1)],
        ['symbol', () => valueKey(Symbol('x'))],
        ['WeakMap', () => valueKey(new WeakMap())],
        ['WeakSet', () => valueKey(new WeakSet())],
        ['Promise', () => valueKey(Promise.resolve())],
        ['DataView', () => valueKey(new DataView(new ArrayBuffer(2)))],
        ['class', () => valueKey(new (class Unknown {})())],
    ])('throws for %s', (_name, run) => expect(run).toThrow(/unsupported value/))

    it.each([
        ['fake Set', () => valueKey(Object.create(Set.prototype) as object)],
        ['fake Map', () => valueKey(Object.create(Map.prototype) as object)],
        ['fake Date', () => valueKey(Object.create(Date.prototype) as object)],
        ['fake RegExp', () => valueKey(Object.create(RegExp.prototype) as object)],
        ['fake boxed Number', () => valueKey(Object.create(Number.prototype) as object)],
    ])(
        'a built-in prototype without internal slots throws the CONTRACT error for %s (review #4)',
        (_name, run) => expect(run).toThrow(/unsupported value/)
    )

    it('returns a stable unsigned 32-bit FNV-1a digest', () => {
        const first = valueHash({ b: 2, a: 1 })
        expect(first).toBe(valueHash({ a: 1, b: 2 }))
        expect(first).toBeGreaterThanOrEqual(0)
        expect(first).toBeLessThanOrEqual(0xffff_ffff)
    })
})

describe('golden property fuzz', () => {
    it('gives shuffled/rebuilt isoequal clones the same key', () => {
        const random = prng(0x51a7e)
        for (let i = 0; i < 1_500; i++) {
            const value = i % 5 === 0 ? randomOrderedCycle(random) : randomTree(random)
            const clone = shuffledClone(value, random)
            const key = valueKey(value)
            expect(isoEqual(value, clone), `isoEqual clone at seed step ${i}`).toBe(true)
            expect(key, `canonical clone key at seed step ${i}`).toBe(valueKey(clone))
            expect(key, `stable key at seed step ${i}`).toBe(valueKey(value))
            expect(JSON.parse(JSON.stringify(key)), `JSON-safe key at seed step ${i}`).toBe(key)
        }
    })

    it('does not merge distinct tree values', () => {
        const random = prng(0xc0111de)
        let checked = 0
        for (let attempts = 0; checked < 3_000 && attempts < 20_000; attempts++) {
            const a = randomTree(random)
            const b = randomTree(random)
            if (isoEqual(a, b)) continue
            expect(valueKey(a), `injective random pair ${checked}`).not.toBe(valueKey(b))
            checked++
        }
        expect(checked).toBe(3_000)
    })
})
