import {
  ArrayData,
  ArrayFormats,
  type ArrayFormat,
  type BundleDef,
  type ScalarType,
  type TypedArray,
} from "@sparkjsdev/radix";

// Half-float bits of a small non-negative integer (exact below 2048)
function halfBits(value: number) {
  if (value === 0) {
    return 0;
  }
  const exponent = Math.floor(Math.log2(value));
  return (
    ((exponent + 15) << 10) | Math.round((value / 2 ** exponent - 1) * 1024)
  );
}

export function pattern(scalar: ScalarType, i: number, c: number) {
  const k = i * 3 + c;
  switch (scalar) {
    case "uint8":
    case "unorm8":
      return k & 0xff;
    case "sint8":
    case "snorm8":
      return (k & 0xff) - 128;
    case "uint16":
      return k & 0xffff;
    case "sint16":
      return (k & 0xffff) - 32768;
    case "float16":
      return halfBits(k & 1023);
    case "uint32":
      return (i * 2654435761 + c) >>> 0;
    case "sint32":
      return (i * 7 + c - 50000) | 0;
    case "float32":
      return k * 0.25;
  }
}

function filled(
  format: ArrayFormat,
  count: number,
  value: (i: number, c: number) => number,
): TypedArray {
  const { components, array } = ArrayFormats.info(format);
  const data = new array(count * components);
  for (let i = 0; i < count; i += 1) {
    for (let c = 0; c < components; c += 1) {
      data[i * components + c] = value(i, c);
    }
  }
  return data as TypedArray;
}

export function dataOf(def: BundleDef, count: number, offset = 0) {
  const data = new ArrayData({ bundles: { b: def }, count });
  for (const [label, format] of Object.entries(def.channels)) {
    data.bundles.b.channels[label].data.set(
      filled(format, count, (i, c) =>
        pattern(ArrayFormats.info(format).scalar, i + offset, c),
      ) as never,
    );
  }
  return data;
}

export function channelOf(data: ArrayData, count: number) {
  const { format, data: values } = data.bundles.b.channels.v;
  return values.subarray(0, count * ArrayFormats.info(format).components);
}
