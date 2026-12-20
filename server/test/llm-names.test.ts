import { describe, expect, it } from "vitest";
import { forbiddenNames } from "../src/llm/names";
import deviceApi from "../src/prompts/device-api.md";

describe("forbiddenNames", () => {
  it("allows every example in the device API", () => {
    const blocks = [...deviceApi.matchAll(/```ruby\n([\s\S]*?)```/g)].map((m) => m[1]);
    expect(blocks.length).toBeGreaterThan(3);
    for (const code of blocks) expect(forbiddenNames(code)).toEqual([]);
  });

  it("allows plain Ruby and AquesTalk's tags", () => {
    const code = [
      'hands = ["ぐー", "ちょき", "ぱー"]',
      "raise ArgumentError, 'x' unless hands.include?(x)",
      "say(\"<NUMK VAL=#{n} COUNTER=こ>\")",
      "r = Math.sqrt(2) * Math::PI",
      "Light.color(255, 0, 0) if Light.attached?",
      "opened = true",
    ].join("\n");
    expect(forbiddenNames(code)).toEqual([]);
  });

  it("finds files, also inside a string", () => {
    expect(forbiddenNames('say(File.read("/etc/client.key"))')).toEqual(["File"]);
    expect(forbiddenNames('say("#{Dir.entries("/etc")}")')).toEqual(["Dir"]);
  });

  it("finds the firmware's own objects and constants of the code's own", () => {
    expect(forbiddenNames("Runner.stop")).toEqual(["Runner"]);
    expect(forbiddenNames("COLORS = [1, 2]")).toEqual(["COLORS"]);
    expect(forbiddenNames("x = $nui")).toEqual(["$nui"]);
  });

  it("finds names that reach objects by name or run strings as code", () => {
    expect(forbiddenNames('Light.class.const_get("fi".capitalize + "le")')).toEqual(["const_get"]);
    expect(forbiddenNames("1.send(:+, 2)")).toEqual(["send"]);
    expect(forbiddenNames('eval("1")')).toEqual(["eval"]);
    expect(forbiddenNames('require "socket"')).toEqual(["require"]);
    expect(forbiddenNames("alias say2 say")).toEqual(["alias"]);
    expect(forbiddenNames("x = `ls`")).toEqual(["`"]);
  });
});
