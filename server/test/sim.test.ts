import { describe, expect, it } from "vitest";
import { runPicoruby } from "../src/clients/simulator/picoruby";

describe("runPicoruby", () => {
  it("runs Ruby with the firmware's gems and prints to stdout", async () => {
    const result = await runPicoruby('puts "#{[1, 2, 3].sum} #{4.even?} #{{a: 1}.dig(:a)} #{JSON.generate([1])}"');
    expect(result).toMatchObject({ status: 0, stdout: ["6 true 1 [1]"], stderr: [] });
  });

  it("has the firmware's pack, Proc and YAML too", async () => {
    const result = await runPicoruby(
      'puts [1, 2].pack("C*").bytes.inspect, "\x01\x02".unpack("n").inspect\n' +
        "add = proc { |a, b| a + b }\nputs add.curry[1][2]\n" +
        'puts YAML.load("a: 1")["a"]',
    );
    expect(result).toMatchObject({ status: 0, stdout: ["[1, 2]", "[258]", "3", "1"], stderr: [] });
  });

  it("runs tasks on a virtual clock", async () => {
    const started = Date.now();
    const result = await runPicoruby(
      [
        "t = Task.new { 3.times { |i| sleep_ms 1000; puts \"child #{i} #{SimClock.ms}\" } }",
        "sleep_ms 2500",
        'puts "main #{SimClock.ms}"',
        "t.join",
        // An hour, as long as a code may run on the nui.
        "sleep_ms 3_600_000",
        'puts "end #{SimClock.ms}"',
      ].join("\n"),
    );
    expect(result.stdout).toEqual(["child 0 1000", "child 1 2000", "main 2500", "child 2 3000", "end 3603000"]);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("ends with the error and its class", async () => {
    const result = await runPicoruby('puts "before"\nraise ArgumentError, "boom"');
    expect(result.status).toBe(1);
    expect(result.stdout).toEqual(["before"]);
    expect(result.stderr.join("\n")).toContain("boom (ArgumentError)");
  });

  it("reports a method that the nui does not have", async () => {
    const result = await runPicoruby("Motor.spin");
    expect(result.status).toBe(1);
    expect(result.stderr.join("\n")).toContain("NameError");
  });
});
