/** Package-neutral marker shared with isoequal and other structural tools. */
export const UNORDERED: unique symbol = Symbol.for('unordered-collection') as never

export interface ValueKeyOptions {
    /** Treat matching objects as unordered iterables (multisets). */
    isUnorderedCollection?: (value: object) => boolean
}

const DELIMITER = '\u001d'
const objectKeys = Object.keys
const getPrototypeOf = Object.getPrototypeOf
const hasOwn = Object.prototype.hasOwnProperty
const iteratorSymbol = Symbol.iterator

const OBJECT_PROTOTYPE = Object.prototype
const ARRAY_PROTOTYPE = Array.prototype
const SET_PROTOTYPE = Set.prototype
const MAP_PROTOTYPE = Map.prototype
const DATE_PROTOTYPE = Date.prototype
const REGEXP_PROTOTYPE = RegExp.prototype
const ARRAY_BUFFER_PROTOTYPE = ArrayBuffer.prototype
const NUMBER_PROTOTYPE = Number.prototype
const STRING_PROTOTYPE = String.prototype
const BOOLEAN_PROTOTYPE = Boolean.prototype
const BIGINT_PROTOTYPE = BigInt.prototype

const dateValueOf = Date.prototype.valueOf
const regexpSource = Object.getOwnPropertyDescriptor(RegExp.prototype, 'source')!.get!
const regexpFlags = Object.getOwnPropertyDescriptor(RegExp.prototype, 'flags')!.get!
const setValues = Set.prototype.values
const mapEntries = Map.prototype.entries
const numberValueOf = Number.prototype.valueOf
const stringValueOf = String.prototype.valueOf
const booleanValueOf = Boolean.prototype.valueOf
const bigintValueOf = BigInt.prototype.valueOf

const typedArrayNames = new Map<object, string>()
for (const name of [
    'Int8Array',
    'Uint8Array',
    'Uint8ClampedArray',
    'Int16Array',
    'Uint16Array',
    'Int32Array',
    'Uint32Array',
    'Float32Array',
    'Float64Array',
    'BigInt64Array',
    'BigUint64Array',
] as const) {
    const Constructor = globalThis[name] as unknown as { new (length: number): ArrayBufferView }
    if (typeof Constructor === 'function') typedArrayNames.set(getPrototypeOf(new Constructor(0)), name)
}

interface Context {
    active: Map<object, number>
    stack: object[]
    forbidden: Set<object> | undefined
    options: ValueKeyOptions
}

/** A length-framed record. Parsing never has to guess where payload ends. */
function record(tag: string, payload = ''): string {
    return `${DELIMITER}${tag}${payload.length}:${payload}`
}

/**
 * Escape UTF-16 code units to printable ASCII. This escapes the structural
 * delimiter, backslashes, control characters, non-ASCII, and lone surrogates.
 */
function escapeString(value: string): string {
    let out = ''
    for (let i = 0; i < value.length; i++) {
        const unit = value.charCodeAt(i)
        if (unit >= 0x20 && unit <= 0x7e && unit !== 0x5c) {
            out += value[i]
        } else if (unit === 0x5c) {
            out += '\\\\'
        } else {
            out += `\\u${unit.toString(16).padStart(4, '0')}`
        }
    }
    return out
}

function stringRecord(value: string): string {
    return record('s', escapeString(value))
}

function numberPayload(value: number): string {
    if (Number.isNaN(value)) return 'nan'
    if (Object.is(value, -0)) return '-0'
    if (value === Infinity) return '+inf'
    if (value === -Infinity) return '-inf'
    return String(value)
}

function primitive(value: unknown): string | undefined {
    if (value === null) return record('l')
    switch (typeof value) {
        case 'string':
            return stringRecord(value)
        case 'number':
            return record('n', numberPayload(value))
        case 'bigint':
            return record('i', String(value))
        case 'boolean':
            return record(value ? 't' : 'f')
        case 'undefined':
            return record('u')
        case 'symbol':
            throw unsupported('symbol')
        case 'function':
            throw unsupported('function')
        case 'object':
            return undefined
    }
}

function unsupported(kind: string): TypeError {
    return new TypeError(`valuehash: unsupported value (${kind}); a canonical key cannot be produced soundly`)
}

function unorderedCycle(): TypeError {
    return new TypeError(
        'valuehash: cycles through unordered collections are unsupported because member order has no canonical traversal'
    )
}

/* An object can carry a built-in prototype without the matching internal
 * slots (Object.create(Set.prototype), a fake Date) — the intrinsic then
 * throws an engine-internal TypeError. Convert that to the documented
 * unsupported() contract instead of leaking "called on incompatible
 * receiver". */
function intrinsicOf<T>(fn: () => T): T {
    try {
        return fn()
    } catch {
        throw unsupported('an object with a built-in prototype but missing internal slots')
    }
}

function bytes(value: ArrayBuffer | ArrayBufferView): string {
    let view: Uint8Array
    try {
        view = value instanceof ArrayBuffer
            ? new Uint8Array(value)
            : new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
    } catch {
        throw unsupported('detached ArrayBuffer')
    }
    let out = ''
    for (let i = 0; i < view.length; i++) out += view[i].toString(16).padStart(2, '0')
    return out
}

function typedArrayContent(value: ArrayBufferView, name: string): string {
    if (name === 'Float32Array' || name === 'Float64Array') {
        let out = ''
        for (const item of value as Float32Array | Float64Array) out += record('n', numberPayload(item))
        return record('f', out)
    }
    return record('b', bytes(value))
}

function sortedProperties(value: object, context: Context): string {
    const keys = objectKeys(value).sort()
    let out = ''
    for (const key of keys) out += stringRecord(key) + encode((value as Record<string, unknown>)[key], context)
    return record('p', out)
}

function memberContext(context: Context): Context {
    const forbidden = new Set(context.forbidden)
    for (const value of context.stack) forbidden.add(value)
    return { active: new Map(), stack: [], forbidden, options: context.options }
}

function unorderedItems(items: Iterable<unknown>, context: Context): string {
    const encoded: string[] = []
    for (const item of items) encoded.push(encode(item, memberContext(context)))
    encoded.sort()
    return record('m', encoded.join(''))
}

function unorderedMap(value: Map<unknown, unknown>, context: Context): string {
    const entries: string[] = []
    for (const [key, item] of mapEntries.call(value) as IterableIterator<[unknown, unknown]>) {
        const isolated = memberContext(context)
        entries.push(record('e', encode(key, isolated) + encode(item, isolated)))
    }
    entries.sort()
    return record('m', entries.join(''))
}

function customUnordered(value: object, context: Context): string {
    const iterator = (value as Record<PropertyKey, unknown>)[iteratorSymbol]
    if (typeof iterator !== 'function') {
        throw new TypeError('valuehash: an object declared unordered must be iterable')
    }
    return record('q', unorderedItems(iterator.call(value) as Iterable<unknown>, context))
}

function isDeclaredUnordered(value: object, options: ValueKeyOptions): boolean {
    return (
        (value as Record<symbol, unknown>)[UNORDERED] === true ||
        (options.isUnorderedCollection !== undefined && options.isUnorderedCollection(value))
    )
}

function arrayBody(value: unknown[], context: Context): string {
    let out = ''
    for (let i = 0; i < value.length; i++) {
        out += hasOwn.call(value, i) ? encode(value[i], context) : record('h')
    }
    return out
}

function objectBody(value: Record<string, unknown>, context: Context): string {
    const keys = objectKeys(value).sort()
    let out = ''
    for (const key of keys) out += stringRecord(key) + encode(value[key], context)
    return out
}

function composite(value: object, context: Context): string {
    const prototype = getPrototypeOf(value)

    if (isDeclaredUnordered(value, context.options)) return customUnordered(value, context)

    if (prototype === OBJECT_PROTOTYPE) return record('o', objectBody(value as Record<string, unknown>, context))
    if (prototype === null) return record('O', objectBody(value as Record<string, unknown>, context))
    if (prototype === ARRAY_PROTOTYPE && Array.isArray(value)) return record('a', arrayBody(value, context))
    if (prototype === SET_PROTOTYPE) {
        const values = intrinsicOf(() => setValues.call(value) as IterableIterator<unknown>)
        const members = unorderedItems(values, context)
        return record('S', sortedProperties(value, context) + members)
    }
    if (prototype === MAP_PROTOTYPE) {
        intrinsicOf(() => mapEntries.call(value)) // slot probe before any recursion
        return record('M', sortedProperties(value, context) + unorderedMap(value as Map<unknown, unknown>, context))
    }
    if (prototype === DATE_PROTOTYPE) return record('d', numberPayload(intrinsicOf(() => dateValueOf.call(value))))
    if (prototype === REGEXP_PROTOTYPE) {
        return record(
            'r',
            stringRecord(intrinsicOf(() => regexpSource.call(value))) +
                stringRecord(intrinsicOf(() => regexpFlags.call(value)))
        )
    }
    if (prototype === ARRAY_BUFFER_PROTOTYPE) return record('b', bytes(value as ArrayBuffer))
    if (prototype === NUMBER_PROTOTYPE)
        return record('x', record('n', numberPayload(intrinsicOf(() => numberValueOf.call(value)))))
    if (prototype === STRING_PROTOTYPE) return record('x', stringRecord(intrinsicOf(() => stringValueOf.call(value))))
    if (prototype === BOOLEAN_PROTOTYPE) {
        return record('x', record(intrinsicOf(() => booleanValueOf.call(value)) ? 't' : 'f'))
    }
    if (prototype === BIGINT_PROTOTYPE)
        return record('x', record('i', String(intrinsicOf(() => bigintValueOf.call(value)))))

    if (ArrayBuffer.isView(value)) {
        if (value instanceof DataView) throw unsupported('DataView')
        const name = typedArrayNames.get(prototype)
        // e.g. Float16Array (a first-class built-in on newer engines this
        // version does not yet key) — sound to refuse, honest to name it.
        if (name === undefined) throw unsupported('an ArrayBuffer view this version does not key (e.g. Float16Array)')
        return record('v', stringRecord(name) + typedArrayContent(value, name))
    }

    if (value instanceof WeakMap) throw unsupported('WeakMap')
    if (value instanceof WeakSet) throw unsupported('WeakSet')
    if (value instanceof Promise) throw unsupported('Promise')
    throw unsupported('class instance with an unknown prototype')
}

function encode(value: unknown, context: Context): string {
    const scalar = primitive(value)
    if (scalar !== undefined) return scalar

    const object = value as object
    if (context.forbidden?.has(object)) throw unorderedCycle()

    const activeIndex = context.active.get(object)
    if (activeIndex !== undefined) return record('c', String(context.stack.length - activeIndex))

    const index = context.stack.length
    context.active.set(object, index)
    context.stack.push(object)
    try {
        return composite(object, context)
    } finally {
        context.stack.pop()
        context.active.delete(object)
    }
}

export function createSerializer(options: ValueKeyOptions = {}): (value: unknown) => string {
    return (value: unknown): string =>
        encode(value, { active: new Map(), stack: [], forbidden: undefined, options })
}
