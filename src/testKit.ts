export function prng(seed: number): () => number {
    let state = seed >>> 0
    return () => {
        state += 0x6d2b79f5
        let value = state
        value = Math.imul(value ^ (value >>> 15), value | 1)
        value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
        return ((value ^ (value >>> 14)) >>> 0) / 0x1_0000_0000
    }
}

const leaves: unknown[] = [
    null,
    undefined,
    false,
    true,
    0,
    -0,
    1,
    -17.5,
    NaN,
    Infinity,
    -Infinity,
    '',
    'plain',
    '\u001d:n1:0',
    '\ud800 lone',
    0n,
    -999999999999999999n,
]

function integer(random: () => number, max: number): number {
    return Math.floor(random() * max)
}

export function randomTree(random: () => number, depth = 3): unknown {
    if (depth <= 0 || random() < 0.3) return leaves[integer(random, leaves.length)]
    const width = integer(random, 4)
    switch (integer(random, 12)) {
        case 0: {
            const value = new Array(width)
            for (let i = 0; i < width; i++) if (random() < 0.7) value[i] = randomTree(random, depth - 1)
            return value
        }
        case 1: {
            const value: Record<string, unknown> = {}
            for (let i = 0; i < width; i++) value[`k${integer(random, 8)}_${i}`] = randomTree(random, depth - 1)
            return value
        }
        case 2: {
            const value = Object.create(null) as Record<string, unknown>
            for (let i = 0; i < width; i++) value[`n${i}`] = randomTree(random, depth - 1)
            return value
        }
        case 3: {
            const value = new Set<unknown>()
            for (let i = 0; i < width; i++) value.add(randomTree(random, depth - 1))
            return value
        }
        case 4: {
            const value = new Map<unknown, unknown>()
            for (let i = 0; i < width; i++) value.set(randomTree(random, depth - 1), randomTree(random, depth - 1))
            return value
        }
        case 5:
            return new Date(integer(random, 2_000_000_000) - 1_000_000_000)
        case 6:
            return new RegExp(random() < 0.5 ? 'a+b' : '[\\s\\S]', random() < 0.5 ? 'gi' : 'u')
        case 7:
            return new Uint8Array(Array.from({ length: width + 1 }, () => integer(random, 256)))
        case 8:
            return new Int32Array(Array.from({ length: width + 1 }, () => integer(random, 200) - 100))
        case 9: {
            const value = new Uint8Array(Array.from({ length: width + 1 }, () => integer(random, 256)))
            return value.buffer
        }
        case 10:
            return Object(leaves[integer(random, 12)] as string | number | boolean | bigint)
        default:
            return randomTree(random, 0)
    }
}

export function randomOrderedCycle(random: () => number): unknown {
    const count = 1 + integer(random, 7)
    const nodes: Array<Record<string, unknown> | unknown[]> = Array.from({ length: count }, (_, i) =>
        i % 2 === 0 ? { label: integer(random, 5) } : [integer(random, 5)]
    )
    for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i]
        const target = nodes[integer(random, nodes.length)]
        if (Array.isArray(node)) node.push(target)
        else node.next = target
    }
    return nodes[0]
}

function shuffled<T>(values: T[], random: () => number): T[] {
    for (let i = values.length - 1; i > 0; i--) {
        const j = integer(random, i + 1)
        ;[values[i], values[j]] = [values[j], values[i]]
    }
    return values
}

export function shuffledClone<T>(root: T, random: () => number): T {
    const seen = new Map<object, unknown>()

    const clone = (value: unknown): unknown => {
        if (value === null || typeof value !== 'object') return value
        const prior = seen.get(value)
        if (prior !== undefined) return prior

        if (Array.isArray(value)) {
            const copy = new Array(value.length)
            seen.set(value, copy)
            for (let i = 0; i < value.length; i++) if (Object.hasOwn(value, i)) copy[i] = clone(value[i])
            return copy
        }
        if (value instanceof Set) {
            const copy = new Set<unknown>()
            seen.set(value, copy)
            for (const item of shuffled([...value], random)) copy.add(clone(item))
            return copy
        }
        if (value instanceof Map) {
            const copy = new Map<unknown, unknown>()
            seen.set(value, copy)
            for (const [key, item] of shuffled([...value], random)) copy.set(clone(key), clone(item))
            return copy
        }
        if (value instanceof Date) {
            const copy = new Date(value.valueOf())
            seen.set(value, copy)
            return copy
        }
        if (value instanceof RegExp) {
            const copy = new RegExp(value.source, value.flags)
            seen.set(value, copy)
            return copy
        }
        if (value instanceof ArrayBuffer) {
            const copy = value.slice(0)
            seen.set(value, copy)
            return copy
        }
        if (ArrayBuffer.isView(value)) {
            const Constructor = value.constructor as { new (source: ArrayLike<number | bigint>): ArrayBufferView }
            const copy = new Constructor(value as unknown as ArrayLike<number | bigint>)
            seen.set(value, copy)
            return copy
        }
        const prototype = Object.getPrototypeOf(value)
        if (
            prototype === Number.prototype ||
            prototype === String.prototype ||
            prototype === Boolean.prototype ||
            prototype === BigInt.prototype
        ) {
            const copy = Object((value as { valueOf(): unknown }).valueOf())
            seen.set(value, copy)
            return copy
        }
        const copy = Object.create(prototype) as Record<string, unknown>
        seen.set(value, copy)
        for (const key of Object.keys(value)) copy[key] = clone((value as Record<string, unknown>)[key])
        return copy
    }

    return clone(root) as T
}
