import { Effect, Option, Schema } from "effect";

export const dropInvalidDecoding = Effect.succeed(Option.none());

export const LenientBoolean = Schema.Boolean.pipe(
  Schema.catchDecoding(() => dropInvalidDecoding),
);

export const LenientFinite = Schema.Finite.pipe(
  Schema.catchDecoding(() => dropInvalidDecoding),
);

export const LenientNonNegativeFinite = Schema.Finite.check(
  Schema.isGreaterThanOrEqualTo(0),
).pipe(Schema.catchDecoding(() => dropInvalidDecoding));

export const LenientString = Schema.String.pipe(
  Schema.catchDecoding(() => dropInvalidDecoding),
);

export const LenientUnknownRecord = Schema.Record(
  Schema.String,
  Schema.Unknown,
).pipe(Schema.catchDecoding(() => dropInvalidDecoding));
