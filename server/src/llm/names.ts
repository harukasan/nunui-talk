// Keeps the generated code to the device API and plain Ruby. The code runs in
// a Sandbox, which is only a task in the same VM as the firmware: it could
// read any file, such as the client certificate's key in /etc, and say it, if
// a speaker talked the LLM into writing such code. So the code may name only
// the constants below, and none of the methods that reach other objects or
// files by name, run strings as code, or change methods.
//
// The whole code is searched, strings included, so that interpolation such as
// "#{File.read(path)}" is found too. A name in a say string is not a problem,
// as those are kana.

const CONSTANTS = new Set([
  // The device API (server/src/prompts/device-api.md).
  "Chime",
  "Light",
  "Touch",
  // Plain Ruby.
  "Integer",
  "Float",
  "Numeric",
  "String",
  "Symbol",
  "Array",
  "Hash",
  "Range",
  "Proc",
  "NilClass",
  "TrueClass",
  "FalseClass",
  "Comparable",
  "Enumerable",
  "Math",
  "PI",
  "E",
  "Exception",
  "StandardError",
  "RuntimeError",
  "ArgumentError",
  "TypeError",
  "NameError",
  "NoMethodError",
  "ZeroDivisionError",
  "IndexError",
  "KeyError",
  "RangeError",
  "StopIteration",
  "FrozenError",
  "FloatDomainError",
  "NotImplementedError",
  // AquesTalk's tags in say strings (<NUMK VAL=3 COUNTER=こ>).
  "NUM",
  "NUMK",
  "VAL",
  "COUNTER",
]);

const METHODS = [
  // Reaching objects and methods by name.
  "send",
  "__send__",
  "public_send",
  "method",
  "public_method",
  "singleton_method",
  "instance_method",
  "method_missing",
  "const_get",
  "const_set",
  "const_defined?",
  "constants",
  "remove_const",
  "instance_variable_get",
  "instance_variable_set",
  "instance_variables",
  "class_variable_get",
  "class_variable_set",
  "global_variables",
  "each_object",
  "singleton_class",
  // Running strings or other files as code.
  "eval",
  "instance_eval",
  "instance_exec",
  "class_eval",
  "class_exec",
  "module_eval",
  "module_exec",
  "binding",
  "require",
  "require_relative",
  "load",
  "open",
  "system",
  "exec",
  "spawn",
  // Changing methods that the firmware uses.
  "define_method",
  "define_singleton_method",
  "alias_method",
  "remove_method",
  "undef_method",
  "alias",
  "undef",
];

const CONSTANT = /(?<![A-Za-z0-9_])[A-Z][A-Za-z0-9_]*/g;
const METHOD = new RegExp(
  `(?<![A-Za-z0-9_@$])(?:${METHODS.map((m) => m.replace(/[?]/g, "\\?")).join("|")})(?![A-Za-z0-9_?!=])`,
  "g",
);
// The firmware's own global variables.
const GLOBAL = /\$[A-Za-z_][A-Za-z0-9_]*/g;
// Shell commands.
const COMMAND = /`|%x\W/g;

// Returns the names in the code that it may not use, each once.
export function forbiddenNames(code: string): string[] {
  const names = new Set<string>();
  for (const [name] of code.matchAll(CONSTANT)) if (!CONSTANTS.has(name)) names.add(name);
  for (const [name] of code.matchAll(METHOD)) names.add(name);
  for (const [name] of code.matchAll(GLOBAL)) names.add(name);
  for (const [name] of code.matchAll(COMMAND)) names.add(name);
  return [...names];
}

// The error for /v1/fix, so that the LLM writes the code again without them.
export function forbiddenNamesError(names: string[]): string {
  return (
    `The code uses names that the device does not allow: ${names.join(", ")}\n` +
    "Use only the device API and plain Ruby. Use local variables instead of constants of your own."
  );
}
