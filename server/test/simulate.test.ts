import { describe, expect, it } from "vitest";
import stub from "../../tools/stub/device.rb";
import api from "../src/prompts/device-api.md";
import { runPicoruby } from "../src/clients/simulator/picoruby";
import { brokenRule, simulate } from "../src/clients/simulator/simulate";

describe("simulate", () => {
  it("records say and listen as the scenario answers", async () => {
    const code = [
      'say("じゃんけん、ぽん。")',
      'hand = listen(["ぐー", "ちょき", "ぱー"])',
      'say(hand == "ぐー" ? "ぱー。かったよ。" : "まけた。")',
      'again = listen(["うん", "いや"])',
      "puts again.inspect",
    ].join("\n");
    const result = await simulate(code, { listen: ["ぐー"] });
    expect(result).toEqual({
      ok: true,
      ms: 9 * 150 + 3000 + 8 * 150 + 8000,
      // All of it waited for say and listen.
      waited: 9 * 150 + 3000 + 8 * 150 + 8000,
      events: [
        { ms: 0, call: "say", args: ["じゃんけん、ぽん。"] },
        { ms: 1350, call: "listen", args: [["ぐー", "ちょき", "ぱー"], { seconds: 8 }], result: "ぐー" },
        { ms: 4350, call: "say", args: ["ぱー。かったよ。"] },
        // The scenario ran out: nothing was heard, after the whole 8 seconds.
        { ms: 5550, call: "listen", args: [["うん", "いや"], { seconds: 8 }], result: null },
        { ms: 13550, call: "puts", args: ["nil"] },
      ],
    });
  });

  it("answers web_search as the scenario does", async () => {
    const code = [
      'p web_search("てんき")',
      'p web_search("くいず", { "q" => "問題" }, count: 2, no_repeat: true)',
      'p web_search("ない")',
    ].join("\n");
    const result = await simulate(code, { web_search: ["はれ", [{ q: "なに？" }]] });
    expect(result).toMatchObject({ ok: true, ms: 60_000, waited: 60_000 });
    expect(result.events.filter((e) => e.call === "web_search")).toEqual([
      { ms: 0, call: "web_search", args: ["てんき", null, { count: 1, no_repeat: false }], result: "はれ" },
      { ms: 20_000, call: "web_search", args: ["くいず", { q: "問題" }, { count: 2, no_repeat: true }], result: [{ q: "なに？" }] },
      { ms: 40_000, call: "web_search", args: ["ない", null, { count: 1, no_repeat: false }], result: null },
    ]);
  });

  it.each([
    ['web_search("あ")', [[{ q: "い" }]]],
    ['web_search("あ", { "q" => "問題" })', ["い"]],
    ['web_search("あ", { "q" => "問題" })', [[{ other: "い" }]]],
    ['web_search("あ", { "q" => "問題" })', [[{ q: "い" }, { q: "う" }]]],
  ])("refuses a scenario that %s never gets", async (code, web_search) => {
    const result = await simulate(code, { web_search } as Parameters<typeof simulate>[1]);
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("the scenario's web_search") });
  });

  it("finds nothing after the most web searches of one code", async () => {
    const result = await simulate('11.times { p web_search("あ") }', { web_search: Array(11).fill("い") });
    expect(result.events.filter((e) => e.call === "web_search").map((e) => e.result)).toEqual([...Array(10).fill("い"), null]);
  });

  it("runs the quiz that device-api.md shows for web_search", async () => {
    const code = /### ネットで調べる[\s\S]*?```ruby\n([\s\S]*?)```/.exec(api)![1];
    const quiz = { question: "なに？", right: "ぬい", wrong1: "いぬ", wrong2: "ねこ", reason: "ぬいだから" };
    const played = await simulate(code, { web_search: [[quiz, quiz, quiz]], listen: ["ぬい", "いぬ", "やめる"] });
    const said = played.events.filter((e) => e.call === "say").map((e) => e.args[0]);
    expect(played.ok).toBe(true);
    expect(said).toContain("せいかい！");
    expect(said).toContain("ざんねん。こたえわ、ぬい。");
    expect(said.at(-1)).toBe("また/あそぼーね。");
    const failed = await simulate(code, {});
    expect(failed.events.at(-1)?.args).toEqual(["ごめんね、いまわ/しらべられなかった。また/あとでね。"]);
  });

  it("gives the arguments of the scenario to Skill.args, and records those of Skill.run", async () => {
    const code = 'p Skill.args[:method], Skill.args[:count]\nSkill.run("ひかる", count: 2)\nSkill.run("ひかる")';
    const result = await simulate(code, { args: { method: "String#sub", count: 3 } });
    expect(result).toMatchObject({ ok: true });
    expect(result.events.map((e) => [e.call, e.args])).toEqual([
      ["puts", ['"String#sub"']],
      ["puts", ["3"]],
      ["Skill.run", ["ひかる", { count: 2 }]],
      ["Skill.run", ["ひかる"]],
    ]);
    expect((await simulate("p Skill.args[:method]")).events).toMatchObject([{ args: ["nil"] }]);
  });

  it("moves only the virtual clock with sleep_ms, also in tasks", async () => {
    const started = Date.now();
    const code = [
      "blink = Task.new do",
      "  loop do",
      "    Light.color(255, 0, 0)",
      "    sleep_ms(1000)",
      "    Light.off",
      "    sleep_ms(1000)",
      "  end",
      "end",
      "sleep_ms(2500)",
      "blink.terminate",
      "sleep_ms(600_000)",
      'say("おわり")',
    ].join("\n");
    const result = await simulate(code, { light: true });
    expect(result.ok).toBe(true);
    expect(result.events).toEqual([
      { ms: 0, call: "Light.color", args: [255, 0, 0] },
      { ms: 1000, call: "Light.off", args: [] },
      { ms: 2000, call: "Light.color", args: [255, 0, 0] },
      // terminate waits for the task to stop, a tick of 10 ms.
      { ms: 602510, call: "say", args: ["おわり"] },
    ]);
    expect(result.ms).toBe(602510 + 3 * 150);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("lets a task wait for the voice while another speaks", async () => {
    const code = ['t = Task.new { say("あ") }', 'say("いいい")', "t.join"].join("\n");
    const result = await simulate(code);
    expect(result.events.map((e) => [e.ms, e.args[0]])).toEqual([
      [0, "いいい"],
      // The task waits for the voice, as on the nui.
      [450, "あ"],
    ]);
  });

  it("serves one request at a time, as the nui does", async () => {
    // listen waits until say has ended, as both are requests to the loop.
    const code = ['t = Task.new { listen(["うん"]) }', 'say("あ")', "t.join", "Tap.count(seconds: 1)"].join("\n");
    const result = await simulate(code, { listen: ["うん"] });
    expect(result.events.map((e) => [e.ms, e.call])).toEqual([
      [0, "say"],
      [150, "listen"],
      [3150, "Tap.count"],
    ]);
  });

  it("records the arguments of listen, seconds too", async () => {
    const result = await simulate('listen(seconds: 2)\nlisten(number: true)\nlisten(word: true, start: "り", seconds: 5)');
    expect(result.events.map((e) => e.args)).toEqual([
      [null, { seconds: 2 }],
      [null, { seconds: 8, number: true }],
      [null, { seconds: 5, word: true, start: "り" }],
    ]);
  });

  it("takes an answer of the scenario only once the request starts", async () => {
    const code = 't = Task.new { listen }\nsay("あ")\nt.terminate\nputs listen';
    const result = await simulate(code, { listen: ["はい", "いいえ"] });
    expect(result.events.filter((e) => e.call === "listen").map((e) => e.result)).toEqual(["はい"]);
  });

  it("stops the tasks at the end, running their ensure clauses", async () => {
    const result = await simulate("Task.new do\n  begin\n    sleep_ms(1000)\n  ensure\n    Light.off\n  end\nend\nsleep_ms(10)");
    expect(result).toEqual({ ok: true, ms: 10, waited: 0, events: [{ ms: 10, call: "Light.off", args: [] }] });
    // Also the code's own, when a task ends the code.
    const think = await simulate('Task.new { sleep_ms(10)\n think("おわり") }\nbegin\n  sleep_ms(1000)\nensure\n  Light.off\nend');
    expect(think).toMatchObject({ ok: true, think: "おわり", events: [{ call: "think" }, { call: "Light.off" }] });
    // And the task that ended the code, by think or by the time limit.
    const own = await simulate('begin\n  think("おわり")\nensure\n  Light.off\nend');
    expect(own).toMatchObject({ ok: true, ms: 0, think: "おわり", events: [{ call: "think" }, { call: "Light.off" }] });
    const late = await simulate("begin\n  sleep_ms(10_000)\nensure\n  Light.off\nend", { max_ms: 5000 });
    expect(late).toMatchObject({ ok: false, ms: 5000, events: [{ ms: 5000, call: "Light.off" }] });
    // An ensure clause that never ends is cut after 200 ms.
    const stuck = await simulate("Task.new do\n  begin\n    sleep_ms(1000)\n  ensure\n    10.times { Light.off\n sleep_ms(100) }\n  end\nend\nsleep_ms(10)");
    expect(stuck.events.length).toBeLessThan(10);
  });

  it("counts only the tasks still running, and frees the request of a stopped one", async () => {
    const many = await simulate("300.times do\n  t = Task.new { sleep_ms(10) }\n  t.join\nend");
    expect(many).toMatchObject({ ok: true, ms: 3000 });
    const sequential = await simulate("5.times do\n  t = Task.new { sleep_ms(10) }\n  t.join\nend\nLight.off");
    expect(sequential).toMatchObject({ ok: true, ms: 50 });
    const four = await simulate("5.times { Task.new { sleep_ms(10) } }");
    expect(four.error).toBe("a code can run up to 4 tasks at once besides its own (RuntimeError)");
    // The task over the limit is not made, also when the code rescues the error.
    const rescued = await simulate("4.times { Task.new { sleep_ms(1000) } }\nbegin\n  Task.new { Light.off }\nrescue RuntimeError\nend\nsleep_ms(10)");
    expect(rescued).toMatchObject({ ok: true, events: [] });
    const stopped = await simulate('t = Task.new { say("ながいながいおはなし") }\nsleep_ms(100)\nt.terminate\nsay("やめた")');
    expect(stopped.events.map((e) => [e.ms, e.args[0]])).toEqual([
      [0, "ながいながいおはなし"],
      [110, "やめた"],
    ]);
    // terminate runs the ensure clauses of the task, as on the nui.
    const ensure = await simulate("t = Task.new do\n  begin\n    sleep_ms(1000)\n  ensure\n    Light.off\n  end\nend\nsleep_ms(10)\nt.terminate\nsay(\"あ\")");
    expect(ensure.events.map((e) => [e.ms, e.call])).toEqual([
      [10, "Light.off"],
      [20, "say"],
    ]);
  });

  it("ends with the exception of the code, and the record until then", async () => {
    const result = await simulate('Light.off\nraise ArgumentError, "boom"\nLight.off');
    expect(result).toEqual({ ok: false, error: "boom (ArgumentError)", ms: 0, waited: 0, events: [{ ms: 0, call: "Light.off", args: [] }] });
    const color = await simulate("Light.color(300, 0, 0)");
    expect(color.error).toBe("Light.color takes 0 to 255 (ArgumentError)");
  });

  it("ends with the exception of a task", async () => {
    const result = await simulate('Task.new { sleep_ms(100)\n raise "in the task" }\nsleep_ms(1000)\nsay("まだ")');
    expect(result).toMatchObject({ ok: false, error: "in the task (RuntimeError) in a task of the code", ms: 100, events: [] });
  });

  it("raises as the nui does for a say longer than it says at a time", async () => {
    // 1023 bytes: 340 kana and the 。 at the end.
    const kana = "あ".repeat(340);
    expect(await simulate(`say("${kana}。")`)).toMatchObject({ ok: true });
    expect(await simulate(`say("${kana}あ。")`)).toMatchObject({ ok: false, error: "too long (1026 bytes) (Voice::Error)" });
    // Counted as the nui makes it: the number in a tag, and a 。 at the end.
    const built = await simulate('s = "あ" * 337\nsay(s + "1")');
    expect(built).toMatchObject({ ok: false, error: "too long (1026 bytes) (Voice::Error)" });
    const rescued = await simulate('begin\n  say("あ" * 400)\nrescue Voice::Error\n  say("ながすぎた")\nend');
    expect(rescued).toMatchObject({ ok: true, events: [{ call: "say" }, { call: "say", args: ["ながすぎた"] }] });
  });

  it("reports a part that the nui does not have", async () => {
    const result = await simulate("Motor.spin(3)");
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/Motor.*\(NameError\)/);
  });

  it("stops a code that runs longer than the virtual time allows", async () => {
    const result = await simulate('say("まってて")\nsleep_ms(10_000)\nsay("まだ")', { max_ms: 5000 });
    expect(result).toEqual({
      ok: false,
      error: "the code ran longer than 5 seconds (TimeLimit)",
      ms: 5000,
      waited: 4 * 150,
      events: [{ ms: 0, call: "say", args: ["まってて"] }],
    });
    // A rescue in the code catches the Stop that follows, as on the nui, but
    // the request it makes is never served.
    const rescued = await simulate("begin\n  sleep_ms(3_600_001)\nrescue Exception\n  say(\"にげた\")\nend");
    expect(rescued).toMatchObject({ ok: false, events: [] });
  });

  it("lets the other tasks run until the virtual time runs out", async () => {
    const code = 'Task.new { sleep_ms(100)\n think("おわり") }\nsleep_ms(6000)';
    expect(await simulate(code, { max_ms: 5000 })).toEqual({
      ok: true,
      ms: 100,
      waited: 0,
      events: [{ ms: 100, call: "think", args: ["おわり"] }],
      think: "おわり",
    });
  });

  it("stops recording at the limit of the record", async () => {
    const result = await simulate("1000.times { Light.off }");
    expect(result.ok).toBe(true);
    expect(result.truncated).toBe(true);
    expect(result.events).toHaveLength(500);
  });

  it("ends a code that returns at its top level", async () => {
    const result = await simulate('Light.off\nreturn if Light.attached? == false\nsay("ここは動かない")');
    expect(result).toEqual({
      ok: true,
      ms: 0,
      waited: 0,
      events: [
        { ms: 0, call: "Light.off", args: [] },
        { ms: 0, call: "Light.attached?", args: [], result: false },
      ],
    });
  });

  it("ends the code at think, with the text", async () => {
    const result = await simulate('n = listen(number: true)\nthink("かずは#{n}だって")\nsay("ここは動かない")', { listen: [3] });
    expect(result).toMatchObject({ ok: true, think: "かずは3だって" });
    expect(result.events.map((e) => e.call)).toEqual(["listen", "think"]);
  });

  it("answers the parts that read the world from the scenario", async () => {
    const code = [
      "MotionSensor.start",
      "e = MotionSensor.wait(seconds: 5)",
      "n = Tap.count(seconds: 5)",
      "t = Touch.wait(seconds: 3)",
      "a = ask(\"るではじまることば\")",
      "puts [MotionSensor.orientation, e, n, t, a, Light.attached?].inspect",
    ].join("\n");
    const result = await simulate(code, { motion: [["shaking", 1200]], taps: [2], touch: [true], ask: ["るびー"], orientation: "face_up" });
    expect(result.events.at(-1)).toEqual({ ms: 1000 + 2 * 300 + 1500 + 1000 + 2000, call: "puts", args: ['[:face_up, [:shaking, 1200], 2, true, "るびー", false]'] });
    // Tap.count and ask wait for the nui, as requests to its loop; the waits
    // of MotionSensor and Touch count for the code's time.
    expect(result.waited).toBe(2 * 300 + 1500 + 2000);
    // With nothing in the scenario, nothing happens, after the whole wait.
    const quiet = await simulate("MotionSensor.start\nputs [MotionSensor.wait(seconds: 5), Tap.count(seconds: 2), Touch.wait(seconds: 3)].inspect");
    expect(quiet.events.at(-1)).toEqual({ ms: 10000, call: "puts", args: ["[nil, 0, false]"] });
  });

  it("refuses a code that breaks the rules, without running it", async () => {
    const result = await simulate('require "socket"\nsay("あ")');
    expect(result).toEqual({ ok: false, error: "the code may not load other code (RuleError)", ms: 0, events: [] });
  });

  it("tells a syntax error with the line of the code", async () => {
    const result = await simulate('say("あ")\nif true\nsay("い")');
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/\b2:1: syntax error, expected an `end` to close the conditional clause \(SyntaxError\)$/);
    expect(result.events).toEqual([]);
  });

  it("feels no touch with a lightstick, as the nui", async () => {
    const result = await simulate("puts [Touch.touched?, Touch.wait(seconds: 1)].inspect", { light: true, touch: [true, true] });
    expect(result.events.at(-1)).toEqual({ ms: 1000, call: "puts", args: ["[false, false]"] });
  });

  it("does not end the program by a name that the code builds", async () => {
    // The static check cannot follow a variable, so exit itself refuses.
    const result = await simulate('Light.off\nk = Kernel\nk.send(("ex" + "it").to_sym)');
    expect(result).toEqual({
      ok: false,
      error: "the code may not end the program (RuntimeError)",
      ms: 0,
      waited: 0,
      events: [{ ms: 0, call: "Light.off", args: [] }],
    });
  });

  it("plays the notes by the virtual time, and tells what is heard now", async () => {
    const code = [
      "ToneListener.start(notes: 48..84)",
      "seen = []",
      "[0, 900, 100, 6000, 1000, 5000].each do |ms|",
      "  sleep_ms(ms)",
      "  seen << [ToneListener.current, ToneListener.poll]",
      "end",
      "puts seen.inspect",
      "ToneListener.stop",
      "puts ToneListener.current.inspect",
    ].join("\n");
    const result = await simulate(code, { notes: [[null, 1000], [60, 8000]] });
    expect(result.events.filter((e) => e.call === "puts").map((e) => e.args[0])).toEqual([
      "[[[nil, 0], nil], [[nil, 900], nil], [[60, 0], [nil, 1000]], [[60, 6000], nil], [[60, 7000], nil], [[nil, 4000], [60, 8000]]]",
      "nil",
    ]);
  });

  it("records what is heard now only when it changes", async () => {
    const code = "ToneListener.start(notes: 48..84)\n20.times do\n  ToneListener.current\n  sleep_ms(100)\nend";
    const result = await simulate(code, { notes: [[60, 1000]] });
    expect(result.events.filter((e) => e.call === "ToneListener.current").map((e) => [e.ms, e.result])).toEqual([
      [0, [60, 0]],
      [1000, [null, 0]],
    ]);
  });

  it("waits until a note has ended", async () => {
    const code = "ToneListener.start(notes: 48..84)\n3.times { puts ToneListener.wait(seconds: 5).inspect + elapsed_ms.to_s }";
    const result = await simulate(code, { notes: [[60, 7000]] });
    expect(result.events.filter((e) => e.call === "puts").map((e) => e.args[0])).toEqual(["nil5000", "[60, 7000]7000", "nil12000"]);
  });

  it("refuses notes in the scenario that are not [value, ms]", async () => {
    const result = await simulate("ToneListener.start(notes: 48..84)", { notes: [[60]] as never });
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("notes and tones must be [value, ms]") });
  });

  it("tells a long note from silence, for a code that ends when it is quiet", async () => {
    const code = [
      "ToneListener.start(notes: 48..84)",
      "1200.times do",
      "  note, ms = ToneListener.current",
      "  break if note.nil? && ms >= 5000",
      "  sleep_ms(50)",
      "end",
    ].join("\n");
    expect(await simulate(code, { notes: [[60, 20_000]] })).toMatchObject({ ok: true, ms: 25_000 });
    expect(await simulate(code)).toMatchObject({ ok: true, ms: 5000 });
  });

  it("calculates with integers of thousands of digits, as for pi", async () => {
    const code = [
      "arctan = lambda do |inverse, one|",
      "  term = one / inverse",
      "  sum = term",
      "  square = inverse * inverse",
      "  k = 1",
      "  while term > 0",
      "    k += 2",
      "    term = term / square",
      "    sum = k % 4 == 3 ? sum - term / k : sum + term / k",
      "  end",
      "  sum",
      "end",
      "digits = 2000",
      "one = 10**(digits + 10)",
      "pi = (4 * (4 * arctan.call(5, one) - arctan.call(239, one)) / 10**10).to_s",
      "puts pi.size, pi[0, 11], pi.index(\"999999\")",
    ].join("\n");
    const result = await simulate(code);
    expect(result).toMatchObject({ ok: true });
    expect(result.events.map((e) => e.args[0])).toEqual(["2001", "31415926535", "762"]);
  });

  it("records the settings of ToneListener.start", async () => {
    const result = await simulate("ToneListener.start(freqs: [440], min_ms: 8, cents: 5)\nToneListener.start(notes: 60..72, cents: 20)");
    expect(result.events.map((e) => e.args)).toEqual([[{ freqs: [440], min_ms: 8, cents: 5 }], [{ notes: "60..72", cents: 20 }]]);
  });

  it("keeps the arguments as they were at the call", async () => {
    const result = await simulate('text = "あ"\nsay(text)\ntext << "い"\nsay(text)');
    expect(result.events.map((e) => e.args[0])).toEqual(["あ", "あい"]);
  });

  it("records what the code prints, a line each", async () => {
    const result = await simulate('puts "a", [1, 2]\nprint "b", 3\nx = p(:c)\nputs x.inspect');
    expect(result.events.map((e) => e.args[0])).toEqual(["a", "1", "2", "b3", ":c", ":c"]);
  });

  it("keeps # and quotes in the scenario as they are", async () => {
    const result = await simulate("puts listen.inspect", { listen: ['#{exit} "x" \\ \n'] });
    expect(result.events[0]).toMatchObject({ result: '#{exit} "x" \\ \n' });
  });
});

describe("brokenRule", () => {
  it("refuses what the code may not do", () => {
    expect(brokenRule('require "x"')).toMatch(/load/);
    expect(brokenRule('eval("1")')).toMatch(/eval/);
    expect(brokenRule('send("exit")')).toMatch(/send/);
    expect(brokenRule('Light.off; send(:exit)')).toMatch(/send/);
    expect(brokenRule('Kernel.send(:exit)')).toMatch(/send/);
    expect(brokenRule('self.send(:exit)')).toMatch(/send/);
    expect(brokenRule('method(:exit).call')).toMatch(/send/);
    expect(brokenRule('File.open("/etc/x")')).toMatch(/files/);
    expect(brokenRule("class Light; end")).toMatch(/classes/);
    expect(brokenRule("def Light.off\nend")).toMatch(/objects or modules/);
    expect(brokenRule("def self.x = 1")).toMatch(/objects or modules/);
    expect(brokenRule("def say(kana)\nend")).toMatch(/device API/);
    expect(brokenRule("def sleep_ms(ms) = nil")).toMatch(/device API/);
    expect(brokenRule("def say_twice(kana)\n  say(kana)\n  say(kana)\nend")).toBeNull();
    expect(brokenRule("exit")).toMatch(/end the program/);
    expect(brokenRule("Stub.finish(true)")).toMatch(/simulator/);
    expect(brokenRule("while true\n  say(\"あ\")\nend")).toMatch(/forever/);
    expect(brokenRule("loop do\n  sleep_ms(10)\nend")).toMatch(/outside Task.new/);
    expect(brokenRule('if Light.attached?\n  loop { Light.off }\nend')).toMatch(/outside Task.new/);
  });

  it("takes the names of arguments for what they are, whatever they are called", () => {
    for (const code of [
      'm = Skill.args[:method] || listen("メソッド")',
      'args = Skill.args\nputs args[ :loop ], args[:load]',
      'Skill.run("しらべる", method: "String#sub", load: 1)',
      'Skill.run "しらべる",\n  send: 2',
    ]) {
      expect(brokenRule(code), code).toBeNull();
    }
    expect(brokenRule('[self, "1"].inject(:eval)')).toMatch(/eval/);
    expect(brokenRule("x ? exit:1")).toMatch(/end the program/);
    expect(brokenRule("args[method(:exit)]")).toMatch(/send/);
    expect(brokenRule('Skill.run("a", method: method(:exit))')).toMatch(/send/);
  });

  it("lets loop run in the block of Task.new", () => {
    const code = [
      "blink = Task.new do",
      "  loop do",
      "    Light.color(255, 0, 0) if Light.attached?",
      "    sleep_ms(300)",
      "  end",
      "end",
      "t = Task.new { loop { sleep_ms(100) } }",
      "x = 0",
      "x += 1 while x < 3",
      "while x < 5 do x += 1 end",
      "3.times do |i|",
      '  say("#{i}")',
      "end",
    ].join("\n");
    expect(brokenRule(code)).toBeNull();
  });

  it("accepts the examples that the LLM is given", () => {
    const examples = [...api.matchAll(/```ruby\n([\s\S]*?)```/g)].map((m) => m[1]);
    expect(examples.length).toBeGreaterThan(5);
    for (const example of examples) expect(brokenRule(example), example).toBeNull();
    expect(brokenRule('peer = ESPNow.add_peer("aa:bb:cc:dd:ee:ff")\npeer.send("x")\nESPNow.send(ESPNow::BROADCAST, "y")')).toBeNull();
  });

  it("reads past comments and strings", () => {
    expect(brokenRule('# require "x" and loop\nsay("loop で eval")')).toBeNull();
    expect(brokenRule("say(\"#{loop}\")")).toMatch(/outside Task.new/);
  });
});

describe("tools/stub/device.rb without a scenario", () => {
  it("prints the calls, as tools/run-code.sh shows them", async () => {
    const code = ['say("あ")', "Light.color(1, 2, 3)", "MotionSensor.start", "p MotionSensor.wait(seconds: 3)", "puts Tap.count", 'Skill.run("ひかる")', 'p Skill.accept_proposal("p1")', 'think("おわり")', 'say("ここは動かない")'];
    const result = await runPicoruby(`${stub}\n${code.join("\n")}`);
    expect(result.stdout).toEqual([
      "[say] あ",
      "[Light.color] 1, 2, 3",
      "[MotionSensor.start]",
      "[MotionSensor.wait 3s] [:face_up, 3000]",
      "[:face_up, 3000]",
      "[Tap.count 5s] 3",
      "3",
      "[Skill.run] ひかる",
      "[Skill.accept_proposal] p1",
      "false",
      "[think] おわり",
    ]);
  });
});
