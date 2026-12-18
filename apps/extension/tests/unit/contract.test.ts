import { expectTypeOf, it } from "vitest";
import type { components } from "../../../dashboard/src/schema";
import type { Advice, Position, Preferences } from "../../src/protocol";

type Schemas = components["schemas"];

it("keeps the validated client aligned with the generated OpenAPI types", () => {
  expectTypeOf<Position & Omit<Preferences, "port">>().toMatchTypeOf<
    Schemas["TrainingPosition"]
  >();
  expectTypeOf<Advice>().toMatchTypeOf<Schemas["TrainingAdvice"]>();
  expectTypeOf<keyof Advice>().toEqualTypeOf<keyof Schemas["TrainingAdvice"]>();
  expectTypeOf<keyof Advice["choices"][number]>().toEqualTypeOf<
    keyof Schemas["Choice"]
  >();
});
