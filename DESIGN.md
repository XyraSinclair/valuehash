# valuehash — design

valuehash separates two jobs that digest libraries usually conflate:

1. `valueKey` constructs an exact canonical representation of a supported
   JavaScript value.
2. `valueHash` compresses that representation to 32 bits and therefore gives
   up the no-collision guarantee explicitly.

The implementation descends from priorsio's `hashByVal` experiment. That code
introduced a type delimiter, sorted object keys, circular references, and an
option to escape delimiters in strings. valuehash restates the useful idea as
a small public grammar, makes escaping unconditional, and extends it across a
closed, tested value domain.

## 1. Semantics

The supported logical kinds are:

- SameValue primitives except symbols (`NaN ≡ NaN`, `-0 ≢ 0`);
- plain objects, keyed by sorted own enumerable strings, with normal and null
  prototypes distinguished;
- arrays, keyed by length and every indexed slot, with a hole distinct from
  stored `undefined`;
- unordered Sets and Maps (Map entries are ordered key/value pairs inside an
  unordered outer multiset), including enumerable string properties;
- Date by epoch milliseconds and RegExp by source plus flags;
- ArrayBuffer by bytes; TypedArray by concrete built-in type and viewed
  content (float NaN payloads normalize to the one SameValue `NaN` class);
- boxed string, number, bigint, and boolean by box kind plus primitive value;
- declared unordered iterables by the multiset of yielded values; and
- cycles reached only through ordered edges.

Functions, symbols, WeakMap/WeakSet, Promise, DataView, detached buffers,
unknown class instances, and unknown TypedArray subclasses are rejected. An
unsupported value is an exception, never an identity-based or source-string
fallback: those fallbacks would make a key look canonical when it is not.

Enumerable custom properties on arrays and built-in leaf objects, symbol
properties, descriptors, and non-enumerable properties are not part of the
v0.1 logical value. Set/Map enumerable string properties are included because
their entries are not properties and `Object.keys` therefore selects exactly
the custom surface.

Declared unordered iterables are a logical collection kind: their concrete
class and own fields are intentionally erased, just as their iteration order
is. Multiplicity is retained.

## 2. The wire grammar

Every production is a record:

```text
record := GROUP_SEPARATOR tag decimal_length ":" payload
```

`tag` is one ASCII code unit. `decimal_length` is the exact UTF-16 length of
the payload. Payloads contain either escaped scalar data or a sequence of
complete child records. Representative tags are `s` string, `n` number, `i`
bigint, `a` array, `o` normal plain object, `O` null-prototype object, `S` Set,
`M` Map, `v` TypedArray, `h` sparse hole, and `c` active-cycle reference.
The implementation has the authoritative complete tag table.

Strings are encoded one UTF-16 code unit at a time. Printable ASCII other than
backslash is literal; backslash is doubled; everything else is `\uXXXX`.
Consequences:

- the structural group separator can never occur in user payload;
- a crafted string cannot spell a structural record;
- lone surrogates survive exactly as code units but never occur literally in
  the output; and
- the complete key is ASCII-safe and survives a JSON string round-trip.

Length framing is deliberately redundant with delimiter escaping. The escape
protects the structural namespace; the length lets a decoder skip any payload
without searching for a delimiter and makes concatenated child records
unambiguous.

## 3. Why serialization collisions are eliminated

The proof is constructive: recover the value structure from the key.

1. Read the group separator and one-unit tag.
2. Read decimal digits through `:` and then exactly that many payload units.
3. A scalar tag has one inverse. The number spellings `nan`, `-0`, `+inf`,
   `-inf`, and ordinary `String(number)` images are disjoint. The string escape
   has one left-to-right inverse over UTF-16 code units.
4. For a composite tag, parse child records from its bounded payload until the
   payload is exhausted. Object children occur as string-key/value pairs;
   array children occur by slot, including explicit hole records; Map entries
   have their own pair tag.
5. Distinct JavaScript logical kinds have distinct outer tags, so an array can
   never decode as `{0: ...}`, nor a boxed value as its primitive.

Thus the grammar itself is injective over ordered structures.

Canonicalization does not weaken the argument:

- plain-object keys are unique and sorted, so every permutation maps to one
  sequence and unequal key/value maps still differ at some decoded pair;
- each unordered member or Map entry already has an injective encoding;
  sorting these strings maps exactly one structural multiset to a sequence,
  retaining duplicates; and
- Set/Map custom properties occupy a separately tagged portion of the
  payload, so no member can forge a property or vice versa.

Therefore two unequal supported logical structures cannot obtain the same
`valueKey`. Digest collisions enter only after `valueHash` compresses the key.

## 4. Cycles and sharing

Each ordered serialization keeps a map from active ancestor objects to their
stack position. Re-entering an active ancestor emits a `c` record containing
the positive distance to it. The distance is path-relative: allocation
identity and earlier independent calls never enter the key.

Objects are removed from the active map when their subtree finishes. If the
same object is reached later along a sibling edge, its value is emitted again.
This gives sharing-insensitive, unfolding-style semantics:

```ts
const x = {}
valueKey([x, x]) === valueKey([{}, {}]) // true
```

isoequal deliberately distinguishes those graphs because one has two
reachable objects and the other three. This is the exact caveat to the golden
property: valuehash keys the unfolded value, not the heap's sharing choices.
Cycle closure along the active path remains significant and finite through the
relative back-reference.

## 5. Unordered canonicalization and its boundary

Every Set member, Map entry, or declared-collection item receives a fresh
serialization context. Its complete string is produced independently, the
strings are sorted lexicographically, and the sorted sequence is framed.
Member strings therefore cannot depend on insertion order or on which member
happened to be traversed first.

The independent context carries a forbidden set containing the unordered
collection and every ordered ancestor outside the member. If member traversal
reaches one of them, serialization throws:

```ts
const set = new Set()
set.add(set)
valueKey(set) // TypeError: cycles through unordered collections ...
```

A self-cycle wholly inside one member is allowed because it closes within that
member's own active path. A cycle that crosses the collection boundary would
make the member key depend on an outer graph numbering. Finding a canonical
numbering for arbitrary cyclic unordered graphs is graph canonization; doing
that cheaply is out of scope. isoequal's refinement/search engine can decide
equality for such graphs because deciding a pair is easier than producing one
portable canonical name.

Throwing is part of the soundness contract. Insertion-order output, object
identity salt, or a probabilistic member hash would all return a plausible but
non-canonical key.

## 6. Golden property and the sharing caveat

The test oracle is isoequal, whose primitive, key-order, sparse-array,
Set/Map, built-in, and protocol semantics supply the comparison baseline.
For values in their common logical domain:

```text
isoEqual(a, b)  => valueKey(a) = valueKey(b)
valueKey(a) = valueKey(b) => isoEqual(a, b)
```

The reverse implication is read modulo erased heap sharing, as §4 explains.
The protocol projection also treats all declared iterables as the same logical
multiset kind; callers that need concrete class identity should put an
explicit, stable type tag in the yielded data.

Verification has two seeded fuzz tracks:

- 1,500 supported values are cloned while preserving cycles/sharing and
  shuffling Set/Map insertion order. isoequal must accept each pair and their
  keys must match. The same value is keyed twice as a stability check.
- 3,000 independently generated tree pairs rejected by isoequal must have
  distinct keys. Trees remove the known sharing caveat from this direction.

The generator includes SameValue corners, sparse arrays, shuffled Sets/Maps,
ordered cyclic graphs, null-prototype objects, Dates, RegExps, ArrayBuffers,
TypedArrays, and boxed primitives. Unit cases separately target delimiter
forgery, lone surrogates, unsupported types, custom unordered collections,
contained member cycles, and forbidden boundary cycles.

## 7. Hash layer

`valueHash(v)` first obtains `valueKey(v)`, then applies standard bytewise
32-bit FNV-1a with offset basis `0x811c9dc5` and prime `0x01000193`. Keys are
ASCII-only, so each UTF-16 unit is exactly one UTF-8 byte. The unsigned result
is fast and convenient, but pigeonhole collisions are unavoidable. It must
never be presented as the exact API.

## 8. Complexity

Let `L` be emitted key length. Ordered traversal and framing take `O(L)` time
and active-path space proportional to nesting depth. Because sharing is
unfolded, `L` may exceed the size of the reachable heap and can be large on a
highly shared DAG.

For an unordered collection with `m` member strings totaling `L_m`, member
encoding costs `O(L_m)` and sorting takes `O(m log m)` string comparisons
(comparison cost is prefix-dependent). `valueHash` is another `O(L)` pass and
does not avoid allocating the exact key in v0.1.

## 9. Receipts

`npm run bench` first runs semantic probes against object-hash, hash-it,
node-object-hash, and hash-sum, then uses cyclebench to interleave measured
slices across candidates. Outputs are deliberately incomparable digest types,
so speed comparison uses `agree: false`; the preceding semantic table is the
correctness gate. The README records the Node 24 / Apple Silicon numbers and
labels hash-sum's Set timing as wrong because its output ignores Set contents.
